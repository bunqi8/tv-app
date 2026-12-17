// Smooth vertical-only price-scale auto-fit on order/position hover.
// Expands only the main right price scale via official IPriceScaleApi when an hovered order's TP/SL/DynSL
// lies outside the visible price range, and smoothly restores the user's prior scale on unhover.
(function () {
    'use strict';

    // =========================================================================
    // Order Interaction & Action Telemetry Tracer (Zero-Jank, Non-Sensitive)
    // Captures every hover, drag, drop, edit, chip click, cluster, confirm & sync
    // into FlightRecorder UI Events / Order Trace tab (TVDiag).
    // =========================================================================
    if (!window.TVDiag) {
        const _pendingBuf = window.__tvPendingUiEvents || (window.__tvPendingUiEvents = []);
        const _throttleMap = new Map();
        window.TVDiag = {
            log: (category, message, meta = {}) => {
                try {
                    const now = Date.now();
                    _pendingBuf.push({
                        id: 'ui_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
                        time: now,
                        level: 'ui',
                        type: 'ui_event',
                        category: String(category || 'ui'),
                        source: `diag:${String(category || 'ui')}`,
                        message: String(message || ''),
                        meta: meta && typeof meta === 'object' ? meta : {}
                    });
                    if (_pendingBuf.length > 500) _pendingBuf.splice(0, _pendingBuf.length - 500);
                } catch (_) {}
            },
            logThrottled: (key, minMs, category, message, meta = {}) => {
                const now = Date.now();
                const k = String(key || `${category}:${message}`);
                if ((now - (_throttleMap.get(k) || 0)) < (minMs || 150)) return false;
                _throttleMap.set(k, now);
                window.TVDiag.log(category, message, meta);
                return true;
            },
            clear: () => { _pendingBuf.length = 0; },
            getEvents: () => _pendingBuf.slice()
        };
    }

    const _traceThrottleLocal = new Map();
    function _getExecModeTag(sym) {
        try {
            if (window.TradingEngine && typeof window.TradingEngine.getExecutionMode === 'function') {
                return window.TradingEngine.getExecutionMode(sym);
            }
        } catch (_) {}
        return undefined;
    }
    function _getBrokerTag(sym) {
        try {
            if (window.TradingEngine && typeof window.TradingEngine.getActiveBrokerKey === 'function') {
                return window.TradingEngine.getActiveBrokerKey(sym);
            }
        } catch (_) {}
        return undefined;
    }
    function _traceOrder(category, action, meta = null) {
        try {
            const ui = window.TradeUIInstance || window.TradeUI;
            const sym = (meta && meta.symbol) || (ui && ui.currentSymbol) || undefined;
            const payload = meta ? { ...meta } : {};
            if (sym && !payload.symbol) payload.symbol = sym;
            const mode = sym ? _getExecModeTag(sym) : undefined;
            const brk = sym ? _getBrokerTag(sym) : undefined;
            if (mode && !payload.execMode) payload.execMode = mode;
            if (brk && !payload.broker) payload.broker = brk;
            window.TVDiag?.log?.(category, action, payload);
        } catch (_) {}
    }
    function _traceOrderThrottled(key, minMs, category, action, meta = null) {
        const now = Date.now();
        if ((now - (_traceThrottleLocal.get(key) || 0)) < (minMs || 180)) return;
        _traceThrottleLocal.set(key, now);
        _traceOrder(category, action, meta);
    }
    function _inspectPosDragMiss(ui, e) {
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
                _traceOrderThrottled(`drag_miss:${ticket}`, 220, 'drag', `pos_drag_skip #${ticket} (${reason})`, {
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
    function installOrderActionTracer(ui) {
        if (!ui || ui._tvOrderTracerInstalled) return;
        ui._tvOrderTracerInstalled = true;

        // 1. Hover state transitions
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
                    _traceOrder('hover', foundTicket != null ? `hover_enter #${foundTicket}${role ? ` (${role})` : ''}` : 'hover_leave', {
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
                const pkEl = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
                const pkVisible = Boolean(pkEl && pkEl.style.display !== 'none' && pkEl.isConnected);
                if (!popDomOpen && this._activeHybridMergeMtId) this._activeHybridMergeMtId = null;
                if (popDomOpen && !activePopEl._tvExplicitOpen && !activePopEl._tvPoolAddMode && foundTicket == null && !this._isPointerInHybridMergePopover && !this._isPointerInClusterPicker && this._activeHybridMergeMtId) {
                    const pmHover = this._lastParentMouse;
                    const inHybridTransit = Boolean((pmHover && (Date.now() - pmHover.at) < 420 && isPointInHybridHoverZone(this, pmHover.clientX, pmHover.clientY)) || shouldKeepHoverAlive(this));
                    if (!inHybridTransit && !this._hybridHoverExitTimer) {
                        this._hybridHoverExitTimer = setTimeout(() => {
                            this._hybridHoverExitTimer = null;
                            const curPop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
                            if (!curPop || curPop.style.display === 'none' || curPop._tvExplicitOpen || curPop._tvPoolAddMode) return;
                            if (this._isPointerInHybridMergePopover || this._isPointerInClusterPicker || shouldKeepHoverAlive(this)) return;
                            if (this._hoveredOrderTicket != null && String(this._hoveredOrderTicket).startsWith('mt_')) return;
                            window.TVDraftOrderModes?.hideHybridMergePopover?.(this, { preserveClusterReturn: Boolean(this._hoveredClusterKey) });
                        }, 260);
                    }
                } else {
                    if (foundTicket != null && String(foundTicket).startsWith('mt_') && this._hybridHoverExitTimer) {
                        clearTimeout(this._hybridHoverExitTimer);
                        this._hybridHoverExitTimer = null;
                    }
                }
                return origHover.apply(this, arguments);
            };
        }

        // 2. Desktop position/cluster drag lifecycle
        if (typeof ui._onPosLineDragStart === 'function') {
            const origStart = ui._onPosLineDragStart;
            ui._onPosLineDragStart = function (e) {
                if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.hideHybridMergePopover === 'function') {
                    window.TVDraftOrderModes.hideHybridMergePopover(this);
                }
                const hadSess = Boolean(this._posDragSession);
                const res = origStart.apply(this, arguments);
                const s = this._posDragSession;
                if (s && !hadSess && s.pos) {
                    _traceOrder('drag', `pos_drag_start #${s.pos.ticket}${s.clusterBundle ? ` (cluster ×${s.clusterBundle.count})` : ''}`, {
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
                    _inspectPosDragMiss(this, e);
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
                        _traceOrder('drag', `pos_drag_activate #${ticket} -> ${meta.targetType || 'pending'} @ ${meta.price}`, meta);
                    } else if (prevType !== sAfter.activeTargetType) {
                        _traceOrder('drag', `pos_drag_flip #${ticket} ${prevType || 'none'} -> ${meta.targetType} @ ${meta.price}`, meta);
                    } else {
                        _traceOrderThrottled(`pos_drag_mv:${ticket}`, 180, 'drag', `pos_drag_move #${ticket} ${meta.targetType} @ ${meta.price}`, meta);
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
                    _traceOrder('drag', `pos_drag_end #${s.pos.ticket} (${s.activated ? `drop ${s.activeTargetType} @ ${s.latestPrice}` : 'click_no_drag'})`, {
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

        // 3. Target line dragging (TP / SL / DynSL)
        if (typeof ui._onTargetLineMoving === 'function') {
            const origTgtMove = ui._onTargetLineMoving;
            ui._onTargetLineMoving = function (data, fallbackPos, targetType, lineObj) {
                const res = origTgtMove.apply(this, arguments);
                const cur = (data && data.pos) || fallbackPos;
                if (cur && lineObj) {
                    const px = typeof lineObj.getPrice === 'function' ? lineObj.getPrice() : 0;
                    _traceOrderThrottled(`tgt_mv:${cur.ticket}:${targetType}`, 180, 'drag', `target_line_move #${cur.ticket} ${targetType} @ ${Number(px || 0).toFixed(2)}`, {
                        ticket: cur.ticket,
                        targetType,
                        price: Number(px || 0)
                    });
                }
                return res;
            };
        }

        // 4. Editors, Modals, Confirm Queue & Focus
        const wrapSimple = (fnName, cat, buildMsgAndMeta) => {
            if (typeof ui[fnName] !== 'function') return;
            const orig = ui[fnName];
            ui[fnName] = function () {
                const args = arguments;
                try {
                    const info = buildMsgAndMeta.call(this, args);
                    if (info && info.msg) _traceOrder(cat, info.msg, info.meta || {});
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

        // 5. Confirm bar transitions, submit & dismiss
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
                        _traceOrder('confirm', `confirm_bar #${p.ticket} ${p.actionType} [${p.mode}/${p.status}] ${p.field}=${p.nextPrice}`, {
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
                    _traceOrder('confirm', `confirm_submit #${p.ticket} ${p.actionType} ${p.field}=${p.nextPrice}`, {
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
                    _traceOrder('confirm', `confirm_dismiss #${p.ticket} ${p.actionType} (revert=${Boolean(opts ? opts.revert !== false : true)})`, {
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

        // 6. Chart line sync snapshot (logged only when tickets/targets/lines change)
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
                        _traceOrder('sync', `chart_sync pos=${posParts.length} ord=${ordParts.length}`, {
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

    function _getChartPaneWidgets(chart) {
        try {
            const cw = chart && chart._chartWidget;
            if (!cw) return [];
            if (typeof cw.paneWidgets === 'function') {
                const res = cw.paneWidgets();
                if (Array.isArray(res)) return res;
            }
            const raw = cw._paneWidgets;
            if (Array.isArray(raw)) return raw;
            if (raw && typeof raw.value === 'function') {
                const v = raw.value();
                if (Array.isArray(v)) return v;
            }
        } catch (_) {}
        return [];
    }

    function getMainPriceScaleApi() {
        try {
            if (!window.tvWidget) return null;
            const chart = window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart();
            if (!chart || typeof chart.getPanes !== 'function') return null;
            const pane = (chart.getPanes() || [])[0];
            if (!pane) return null;
            const psApi = (typeof pane.getMainSourcePriceScale === 'function' && pane.getMainSourcePriceScale())
                || (typeof pane.getRightPriceScales === 'function' && pane.getRightPriceScales()[0])
                || null;
            if (!psApi || typeof psApi.getVisiblePriceRange !== 'function' || typeof psApi.setVisiblePriceRange !== 'function') {
                return null;
            }
            if (typeof psApi.isLocked === 'function' && psApi.isLocked()) return null;
            const mode = typeof psApi.getMode === 'function' ? psApi.getMode() : 0;
            // Mode 2 = Percentage, Mode 3 = IndexedTo100 (TradingView ignores setVisiblePriceRange on both)
            if (mode === 2 || mode === 3) return null;
            const mainPw = _getChartPaneWidgets(chart)[0] || null;
            let canvas = mainPw && (typeof mainPw.canvas === 'function' ? mainPw.canvas() : mainPw._canvas);
            let h = (canvas && canvas.clientHeight > 0) ? canvas.clientHeight : 0;
            if (!(h > 0) && window.TradeUI && typeof window.TradeUI._getMainChartPaneCanvas === 'function') {
                const iframe = document.querySelector('#tv_chart_container iframe')
                    || document.querySelector('iframe[id^="tradingview_"]')
                    || document.querySelector('iframe');
                const idoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                const liveCv = idoc ? window.TradeUI._getMainChartPaneCanvas(idoc) : null;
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
            const fm = window.TVFleetMirror;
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
            if (window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function') {
                const mts = window.TradingEngine.getMergedTargets(posLike.symbol || ui.currentSymbol) || [];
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

        // Reserve ~30px top/bottom margin so 22px target pills + axis badges never clip at pane edges
        const padFrac = Math.min(0.11, Math.max(0.065, 30 / Math.max(240, paneHeight || 500)));
        const uPrices = orderPrices.map(toS).filter(Number.isFinite);
        if (uPrices.length === 0) return null;

        const uOrdMin = Math.min(...uPrices);
        const uOrdMax = Math.max(...uPrices);
        if (uOrdMin >= uLo + padFrac * uSpan && uOrdMax <= uHi - padFrac * uSpan) {
            return null;
        }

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

        // Fallback fixed-point expansion when anchor isn't available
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

            // Collect non-dragged order anchor prices so returning toward initial price resets cleanly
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
            // Exact 50% area from anchor toward each edge = Shrink/Reset zone; outer 50% beyond that = Expand scaling zone
            const expandLineUp = aY * 0.5;
            const expandLineDn = aY + (paneH - aY) * 0.5;
            const dy = (st.localY != null && st.prevLocalY != null) ? (st.localY - st.prevLocalY) : 0;
            st.prevLocalY = st.localY;

            const pushTop = st.localY != null
                ? (st.localY < expandLineUp && !(dy > 2))
                : (uDrag >= uHi - 0.12 * uSpan);
            const pushBot = st.localY != null
                ? (st.localY > expandLineDn && !(dy < -2))
                : (uDrag <= uLo + 0.12 * uSpan);

            // Prevent runaway negative / extreme price scales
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

            // Shrink faster as pointer gets closer to initial price inside the 50% shrink zone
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
            if (Number.isFinite(f) && Number.isFinite(t)) {
                psApi.setVisiblePriceRange({ from: f, to: t });
            }
            if (!state.restoring && ui._hoveredOrderTicket != null && typeof ui._renderOrderGroupBracket === 'function') {
                ui._renderOrderGroupBracket(null, ui._hoveredOrderTicket);
            }
            if (rawT < 1) {
                ui._hoverScaleState.animRaf = requestAnimationFrame(step);
            } else {
                ui._hoverScaleState.animRaf = null;
                if (opts && opts.restoreAutoScale && typeof psApi.setAutoScale === 'function') {
                    psApi.setAutoScale(true);
                }
                if (opts && typeof opts.onDone === 'function') opts.onDone();
                requestAnimationFrame(() => {
                    if (typeof ui._renderOrderGroupBracket === 'function') {
                        ui._renderOrderGroupBracket(null, ui._hoveredOrderTicket ?? null);
                    }
                    if (typeof ui._layoutOverlappingChartLines === 'function') {
                        ui._layoutOverlappingChartLines();
                    }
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

    function getMainSeriesPriceToY(ui) {
        try {
            if (!window.tvWidget) return null;
            const ch = window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart();
            const model = ch && ch._chartWidget && ch._chartWidget.model ? ch._chartWidget.model().model() : null;
            const ms = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
            const ps = ms && typeof ms.priceScale === 'function' ? ms.priceScale() : null;
            const firstVal = ms && typeof ms.firstValue === 'function' ? ms.firstValue() : NaN;
            if (!ps || typeof ps.priceToCoordinate !== 'function' || !Number.isFinite(firstVal)) return null;
            return (px) => {
                const n = Number(px);
                if (!Number.isFinite(n) || n <= 0) return NaN;
                const y = ps.priceToCoordinate(n, firstVal);
                return Number.isFinite(y) ? y : NaN;
            };
        } catch (_) {
            return null;
        }
    }

    function getOrderCorridorBounds(ui, ticket) {
        if (!ui || ticket == null || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') {
            return null;
        }
        const found = ui._getAllChartGroupEntries().find(([t]) => String(t) === String(ticket));
        const data = found && found[1];
        if (!data || data.destroyed) return null;
        const isLeft = (typeof ui._isLeftSideOrderData === 'function')
            ? ui._isLeftSideOrderData(data)
            : Boolean(data.isPendingOrderData && !(data.ord && data.ord.isDraft));
        const adapters = [data.posLine, data.line, data.tpLine, data.slLine, data.dynSlLine];
        let minTop = Infinity;
        let maxBottom = -Infinity;
        let minLeft = Infinity;
        let maxRight = -Infinity;
        let paneW = 0;
        let paneH = 0;
        let count = 0;

        const entryRects = [];
        const cardRects = [];
        for (const a of adapters) {
            if (!a) continue;
            if (typeof a.getPrice === 'function') {
                let rawPx = NaN;
                try {
                    if (!('_line' in a) || (a._line && !a._line._isDestroyed)) rawPx = Number(a.getPrice());
                } catch (_) { rawPx = NaN; }
                if (!(rawPx > 0)) continue;
            }
            const m = ui._getLineCanvasHitMetrics(a);
            if (m && m.pane) {
                if (typeof m.pane.width === 'function' && Number.isFinite(m.pane.width())) {
                    paneW = Math.max(paneW, Number(m.pane.width()));
                }
                if (typeof m.pane.height === 'function' && Number.isFinite(m.pane.height())) {
                    paneH = Math.max(paneH, Number(m.pane.height()));
                }
            }
            const yLim = Math.max(4000, (paneH || 1000) * 4);
            if (m && Number.isFinite(m.y) && Math.abs(m.y) <= yLim) {
                if (m.y - 10 < minTop) minTop = m.y - 10;
                if (m.y + 10 > maxBottom) maxBottom = m.y + 10;
            }
            const c = m && m.cache;
            if (!c || !Number.isFinite(c.top) || !Number.isFinite(c.bottom) || !Number.isFinite(c.left) || !Number.isFinite(c.right)) continue;
            if (Math.abs(c.top) > yLim || Math.abs(c.bottom) > yLim) continue;
            const pend = ui._pendingTargetConfirm;
            const isPredCard = Boolean(
                (ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === String(ticket) && (a === ui._hoveredLineAdapter || a._tvCardRole === 'main'))
                || (pend && String(pend.ticket) === String(ticket) && (a === pend.lineObj || a === pend._shiftLineObj || a._tvCardRole === 'main'))
            );
            if (isPredCard && (!Number.isFinite(c._tvTargetLeft) || !Number.isFinite(c._tvTargetRight))) {
                _computePredictedHoverBounds(ui, a, paneW);
            }
            const effTop = (isPredCard && Number.isFinite(c._tvTargetTop)) ? c._tvTargetTop : c.top;
            const effBot = (isPredCard && Number.isFinite(c._tvTargetBottom)) ? c._tvTargetBottom : c.bottom;
            const effLeft = (isPredCard && Number.isFinite(c._tvTargetLeft)) ? c._tvTargetLeft : c.left;
            const effRight = (isPredCard && Number.isFinite(c._tvTargetRight)) ? c._tvTargetRight : c.right;
            count++;
            if (effTop < minTop) minTop = effTop;
            if (effBot > maxBottom) maxBottom = effBot;
            if (effLeft < minLeft) minLeft = effLeft;
            if (effRight > maxRight) maxRight = effRight;
            const box = { left: Math.max(2, effLeft - 14), right: Math.min(paneW || 4000, effRight + 14), top: effTop - 10, bottom: effBot + 10 };
            cardRects.push(box);
            if (a === data.posLine || a === data.line) {
                entryRects.push({ left: effLeft, right: effRight, top: effTop, bottom: effBot });
            }
        }

        // Union entry hover pill bounds so unstaggering a stacked order never leaves the cursor outside the safe zone
        const origRect = ui._hoveredOrderOrigRect;
        if (origRect && String(origRect.ticket) === String(ticket)) {
            if (Number.isFinite(origRect.left) && origRect.left < minLeft) minLeft = origRect.left;
            if (Number.isFinite(origRect.right) && origRect.right > maxRight) maxRight = origRect.right;
            if (Number.isFinite(origRect.top) && origRect.top < minTop) minTop = origRect.top;
            if (Number.isFinite(origRect.bottom) && origRect.bottom > maxBottom) maxBottom = origRect.bottom;
            entryRects.push({ left: origRect.left, right: origRect.right, top: origRect.top, bottom: origRect.bottom });
        }

        // Only include visible on-pane target prices when zoomed so safe zone stays strictly within reachable canvas bounds
        const isExpanded = Boolean(ui._hoverScaleState && ui._hoverScaleState.isExpanded && !ui._hoverScaleState.restoring);

        if (count === 0 && !Number.isFinite(minTop)) return null;
        if (!(paneW > 0)) paneW = Math.max(820, (Number.isFinite(maxRight) ? maxRight + 24 : 820));
        if (!(paneH > 0)) paneH = Math.max(400, (Number.isFinite(maxBottom) ? maxBottom + 24 : 400));
        if (!Number.isFinite(minLeft)) minLeft = Math.max(0, paneW - 180);
        if (!Number.isFinite(maxRight)) maxRight = Math.min(paneW, 180);

        const padX = 14;
        const padY = 10;
        const floatPad = 8;
        const baseLeft = Math.max(2, Math.round(minLeft - padX));
        const baseRight = Math.min(paneW - 2, Math.round(maxRight + padX));
        const cardTop = Math.max(2, Math.round(minTop - padY));
        const cardBottom = Math.min(paneH - 2, Math.round(maxBottom + padY));

        let floatCardLeft = Infinity;
        let floatCardRight = -Infinity;
        let floatCardTop = Infinity;
        let floatCardBottom = -Infinity;
        const safeRegions = [
            { left: baseLeft, right: baseRight, top: cardTop, bottom: cardBottom },
            ...cardRects,
        ];
        const anchorEntry = entryRects[0] || {
            left: minLeft,
            right: maxRight,
            top: minTop,
            bottom: minTop + 22,
        };
        try {
            const iframe = document.querySelector('#tv_chart_container iframe')
                || document.querySelector('iframe[id^="tradingview_"]')
                || document.querySelector('iframe');
            const iframeDoc = iframe ? (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document)) : null;
            const cv0 = (iframeDoc && typeof ui._getMainChartPaneCanvas === 'function')
                ? ui._getMainChartPaneCanvas(iframeDoc)
                : (iframeDoc ? iframeDoc.querySelector('canvas') : null);
            const cvRect = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
            const iframeRect = iframe && typeof iframe.getBoundingClientRect === 'function' ? iframe.getBoundingClientRect() : { left: 0, top: 0 };
            if (cvRect) {
                const originLeft = iframeRect.left + cvRect.left;
                const originTop = iframeRect.top + cvRect.top;
                const ids = ['tv-line-hover-projection', 'tv-cluster-picker'];
                if (ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket)) {
                    ids.push('tv-target-confirm-bar', 'tv-target-confirm-actions');
                }
                for (const id of ids) {
                    const el = document.getElementById(id);
                    if (!el || el.style.display === 'none' || el.style.visibility === 'hidden') continue;
                    const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
                    if (!r || !(r.width > 0) || !(r.height > 0)) continue;
                    const lx = Math.max(0, r.left - originLeft);
                    const rx = r.right - originLeft;
                    const ty = r.top - originTop;
                    const by = r.bottom - originTop;
                    safeRegions.push({ left: lx - floatPad, right: rx + floatPad, top: ty - 12, bottom: by + 12 });
                    // Bridge only horizontally/vertically between this floating UI and the entry card (never across distant TP/SL)
                    if (id === 'tv-cluster-picker') {
                        const brT = Math.min(ty - 10, anchorEntry.top - 18);
                        const brB = Math.max(by + 10, anchorEntry.bottom + 18);
                        const brL = Math.min(lx - 12, anchorEntry.left - 18);
                        const brR = Math.max(rx + 12, anchorEntry.right + 18);
                        safeRegions.push({ left: brL, right: brR, top: brT, bottom: brB });
                    } else {
                        if (lx < floatCardLeft) floatCardLeft = lx;
                        if (rx > floatCardRight) floatCardRight = rx;
                        if (ty < floatCardTop) floatCardTop = ty;
                        if (by > floatCardBottom) floatCardBottom = by;
                    }
                }
            }
        } catch (_) {}

        const corrLeft = Number.isFinite(floatCardLeft) ? Math.max(2, Math.min(baseLeft, floatCardLeft - floatPad)) : baseLeft;
        const corrRight = Number.isFinite(floatCardRight)
            ? Math.min(paneW - 2, Math.max(baseRight, floatCardRight + floatPad))
            : baseRight;
        const corrTopRaw = Number.isFinite(floatCardTop) ? Math.max(2, Math.min(cardTop, floatCardTop - floatPad)) : cardTop;
        const corrBottomRaw = Number.isFinite(floatCardBottom) ? Math.min(paneH - 2, Math.max(cardBottom, floatCardBottom + floatPad)) : cardBottom;

        const outLeft = corrLeft;
        const outRight = corrRight;
        const outTop = corrTopRaw;
        const outBottom = corrBottomRaw;
        ui._latchedHoverZone = {
            ticket: String(ticket),
            corrLeft: outLeft,
            corrRight: outRight,
            corrTop: outTop,
            corrBottom: outBottom,
        };
        if (outLeft < baseLeft || outRight > baseRight || outTop < cardTop || outBottom > cardBottom) {
            safeRegions.push({ left: outLeft, right: outRight, top: outTop, bottom: outBottom });
        }
        return { corrLeft: outLeft, corrRight: outRight, corrTop: outTop, corrBottom: outBottom, safeRegions, paneW, paneH, isLeft, isExpanded };
    }

    function isInOrderCorridor(ui, ticket, localX, localY) {
        const b = getOrderCorridorBounds(ui, ticket);
        if (!b) return false;
        if (Array.isArray(b.safeRegions) && b.safeRegions.length > 0) {
            return b.safeRegions.some(r => localX >= r.left && localX <= r.right && localY >= r.top && localY <= r.bottom);
        }
        return localX >= b.corrLeft && localX <= b.corrRight && localY >= b.corrTop && localY <= b.corrBottom;
    }

    function sync(ui, ticketOrNull, hoverOrigRect) {
        if (!ui) return;
        const st = ui._hoverScaleState;
        if (st && st.symbol !== ui.currentSymbol) {
            cancel(ui);
            ui._hoverScaleState = null;
        }
        const psCtx = getMainPriceScaleApi();
        if (!psCtx) return;

        if (ticketOrNull == null) {
            if (hasActiveInteractionLock(ui)) return;
            const fm = window.TVFleetMirror;
            if (fm && fm.plottedGhosts && fm.plottedGhosts.size > 0 && !(ui._hoverScaleState && ui._hoverScaleState.userModifiedScale)) {
                ticketOrNull = '__FLEET_ALL__';
            }
        }
        if (ticketOrNull == null) {
            if (hasActiveInteractionLock(ui)) return;
            ui._latchedHoverZone = null;
            if (!ui._hoverScaleState || !ui._hoverScaleState.isExpanded || ui._hoverScaleState.userModifiedScale) {
                cancel(ui);
                ui._hoverScaleState = null;
                return;
            }
            const restoreState = ui._hoverScaleState;
            restoreState.restoring = true;
            restoreState.hoverOrigRect = null;
            renderOrderGroupBrackets(ui, null, null);
            runAnim(ui, psCtx.psApi, { from: restoreState.baselineFrom, to: restoreState.baselineTo }, psCtx.isLog, {
                durationMs: 220,
                restoreAutoScale: Boolean(restoreState.baselineAutoScale),
                onDone: () => {
                    if (ui._hoverScaleState === restoreState) ui._hoverScaleState = null;
                    renderOrderGroupBrackets(ui, null, null);
                },
            });
            return;
        }

        if (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return;
        if (ui._hoverScaleState && ui._hoverScaleState.userModifiedScale) return;
        if (!ui._hoverScaleState) {
            const cur = psCtx.psApi.getVisiblePriceRange();
            if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) return;
            const autoScale = typeof psCtx.psApi.isAutoScale === 'function' ? Boolean(psCtx.psApi.isAutoScale()) : true;
            ui._hoverScaleState = {
                symbol: ui.currentSymbol,
                ticket: String(ticketOrNull),
                baselineFrom: cur.from,
                baselineTo: cur.to,
                baselineAutoScale: autoScale,
                isExpanded: false,
                restoring: false,
                animRaf: null,
                animToken: 0,
                userModifiedScale: false,
                hoverOrigRect: null,
            };
        }

        const curState = ui._hoverScaleState;
        curState.ticket = String(ticketOrNull);
        curState.restoring = false;
        if (hoverOrigRect && (!curState.hoverOrigRect || !curState.isExpanded)) {
            curState.hoverOrigRect = hoverOrigRect;
        }
        let anchorPrice = curState.anchorPrice || null;
        if (hoverOrigRect && hoverOrigRect.adapter && typeof hoverOrigRect.adapter.getPrice === 'function') {
            const p = Number(hoverOrigRect.adapter.getPrice());
            if (Number.isFinite(p) && p > 0) anchorPrice = p;
        }
        if (!(anchorPrice > 0) && typeof ui._getAllChartGroupEntries === 'function') {
            const foundE = ui._getAllChartGroupEntries().find(([t]) => String(t) === String(ticketOrNull));
            const ent = foundE && foundE[1];
            const entryLine = ent && (ent.posLine || ent.line);
            const p = entryLine && typeof entryLine.getPrice === 'function' ? Number(entryLine.getPrice()) : NaN;
            if (Number.isFinite(p) && p > 0) anchorPrice = p;
        }
        if (anchorPrice > 0) curState.anchorPrice = anchorPrice;

        const prices = collectOrderScalePrices(ui, ticketOrNull);
        const target = computeExpandedPriceRange(
            { from: curState.baselineFrom, to: curState.baselineTo },
            prices,
            psCtx.paneHeight,
            psCtx.isLog,
            anchorPrice
        );

        if (!target) {
            if (curState.isExpanded) {
                // Keep price scale latched only while user canceled a draft TP/SL on the SAME ticket
                if ((ui.isMouseOverChart || ui._isPointerInClusterPicker) && ui._latchedHoverZone && String(ui._latchedHoverZone.ticket) === String(ticketOrNull) && Date.now() < Number(ui._latchedGraceUntil || 0)) {
                    return;
                }
                curState.restoring = true;
                curState.hoverOrigRect = null;
                renderOrderGroupBrackets(ui, null, null);
                runAnim(ui, psCtx.psApi, { from: curState.baselineFrom, to: curState.baselineTo }, psCtx.isLog, {
                    durationMs: 220,
                    restoreAutoScale: Boolean(curState.baselineAutoScale),
                    onDone: () => {
                        if (ui._hoverScaleState === curState) ui._hoverScaleState = null;
                        renderOrderGroupBrackets(ui, null, null);
                    },
                });
            } else {
                ui._hoverScaleState = null;
            }
            return;
        }

        curState.isExpanded = true;
        renderOrderGroupBrackets(ui, null, ticketOrNull);
        runAnim(ui, psCtx.psApi, target, psCtx.isLog, {
            durationMs: 240,
            restoreAutoScale: false,
        });
    }

    function markUserOverride(ui) {
        if (!ui || !ui._hoverScaleState) return;
        ui._hoverScaleState.userModifiedScale = true;
        cancel(ui);
    }

    function onDrawFrame(ui, lineAdapter) {
        if (!ui || !lineAdapter) return;
        const now = Date.now();
        if (ui.nativeLines && ui.nativeLines.size > 0 && !(now - (ui._tvExecDrawSyncAt || 0) < 160)) {
            ui._tvExecDrawSyncAt = now;
            scheduleExecCandleMarkersSync(ui);
        }
        if (!ui._hoverScaleState || ui._hoverScaleState.animRaf == null || ui._bracketMicrotaskPending) return;
        const hoverT = typeof ui._getIsolateOrderTicket === 'function' ? ui._getIsolateOrderTicket() : ui._hoveredOrderTicket;
        if (hoverT != null && String(lineAdapter._tvGroupTicket) === String(hoverT)) {
            ui._bracketMicrotaskPending = true;
            queueMicrotask(() => {
                ui._bracketMicrotaskPending = false;
                if (typeof ui._renderOrderGroupBracket === 'function') {
                    ui._renderOrderGroupBracket(null, hoverT);
                }
            });
        }
    }

    function setCardSqueezeTier(ui, adapter, tier) {
        if (!adapter) return false;
        const nextTier = Math.max(0, Math.min(2, Number(tier) || 0));
        const curTier = Number(adapter._tvSqueezeTier || 0);
        if (!adapter._tvCompactTarget && adapter._tvOrigBodyFont === undefined) {
            try {
                adapter._tvOrigBodyFont = typeof adapter.getBodyFont === 'function' ? (adapter.getBodyFont() || 'bold 11px Verdana') : 'bold 11px Verdana';
                adapter._tvOrigQtyFont = typeof adapter.getQuantityFont === 'function' ? (adapter.getQuantityFont() || 'bold 11px Verdana') : 'bold 11px Verdana';
            } catch (_) {
                adapter._tvOrigBodyFont = 'bold 11px Verdana';
                adapter._tvOrigQtyFont = 'bold 11px Verdana';
            }
        }
        if (curTier === nextTier) return false;
        adapter._tvSqueezeTier = nextTier;
        const isCmp = Boolean(adapter._tvCompactTarget);
        // Never shrink font below crisp 9px Verdana; compacting height & padding reduces card box size while preserving readability
        const font = isCmp
            ? 'bold 9px Verdana'
            : (nextTier >= 1 ? 'bold 9px Verdana' : (adapter._tvOrigBodyFont || 'bold 11px Verdana'));
        const qFont = isCmp ? 'bold 9px Verdana' : (nextTier >= 1 ? 'bold 9px Verdana' : (adapter._tvOrigQtyFont || font));
        try {
            if (typeof adapter.setBodyFont === 'function') adapter.setBodyFont(font);
            if (typeof adapter.setQuantityFont === 'function') adapter.setQuantityFont(qFont);
        } catch (_) {}
        if (ui && typeof ui._forceLineRedraw === 'function') ui._forceLineRedraw(adapter);
        return true;
    }

    function _getLivePosPnl(ui, pos) {
        if (!pos) return 0;
        const basePnl = Number(pos.profit || 0);
        if (!ui) return Number(basePnl.toFixed(2));
        const chartSym = typeof ui._normalizeCleanSymbol === 'function'
            ? ui._normalizeCleanSymbol(ui.currentSymbol)
            : String(ui.currentSymbol || '').split(':').pop().toUpperCase().trim();
        const pSym = typeof ui._normalizeCleanSymbol === 'function'
            ? ui._normalizeCleanSymbol(pos.symbol || ui.currentSymbol)
            : String(pos.symbol || '').split(':').pop().toUpperCase().trim();
        if (chartSym && pSym === chartSym && typeof ui._estimatePositionPnlAtPrice === 'function') {
            const isBuy = String(pos.type || 'BUY').toUpperCase().includes('BUY');
            const liveBid = Number(ui.currentBid || 0);
            const liveAsk = Number(ui.currentAsk || 0);
            const liveFallback = Number(ui.lastLiveCandlePrice || ui.currentLivePrice || 0);
            const exitPx = (isBuy ? liveBid : liveAsk) || liveFallback || Number(pos.current_price || 0);
            if (exitPx > 0) {
                const liveEst = Number(ui._estimatePositionPnlAtPrice(pos, exitPx));
                const refCur = Number(pos.current_price || 0);
                if (refCur > 0) {
                    const baseEst = Number(ui._estimatePositionPnlAtPrice(pos, refCur));
                    if (Number.isFinite(liveEst) && Number.isFinite(baseEst)) {
                        return Number((basePnl + (liveEst - baseEst)).toFixed(2));
                    }
                } else if (Number.isFinite(liveEst)) {
                    return Number(liveEst.toFixed(2));
                }
            }
        }
        return Number(basePnl.toFixed(2));
    }

    function _resolveTargetGlowMode(ui, posLike, data, role) {
        if (!ui || !posLike) return null;
        try {
            const getMode = typeof ui._getTargetStealthMode === 'function' ? (f) => ui._getTargetStealthMode(posLike, f) : null;
            if (role === 'tp') {
                const m = getMode ? getMode('tp') : 'mt5';
                return m === 'armed' ? 'armed' : null;
            }
            if (role === 'sl') {
                const m = getMode ? getMode('sl') : 'mt5';
                if (m === 'gapped') return 'gapped';
                if (m === 'armed') return 'armed';
                return null;
            }
            if (role === 'dyn') {
                const r = typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(posLike) : null;
                if (r && r.sl_gap_warning) return 'gapped';
                const m = getMode ? getMode('sl') : 'mt5';
                if (m === 'gapped') return 'gapped';
                if (m === 'armed' || (r && r.hide_sl && r.sl_revealed)) return 'armed';
                return null;
            }
        } catch (_) {}
        return null;
    }

    function _buildUniversalAllOrdersBundle(ui) {
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function') return null;
        const entries = ui._getAllChartGroupEntries();
        const members = [];
        for (const [ticket, d] of entries) {
            if (!d || d.destroyed) continue;
            const isPoolMt = Boolean(d.isMergedTargetEntry && d.mergedTarget);
            const isOrdEntry = Boolean(!isPoolMt && d.isPendingOrderData && d.ord && !d.pos);
            const isNetSplit = Boolean(isOrdEntry && d.ord && d.ord.reduceOnly && (d.ord.netExitRole === 'tp' || d.ord.netExitRole === 'sl'));
            if (isPoolMt) {
                const mt = d.mergedTarget;
                const mRole = mt.role === 'sl' ? 'sl' : 'tp';
                const p = d.pos || mt;
                const ad = mRole === 'sl' ? (d.slLine || d.tpLine) : (d.tpLine || d.slLine);
                if (!p || !(Number(mt.lots || p.lots || 0) > 1e-6)) continue;
                const isBuy = String(mt.side || p.type || 'BUY').toUpperCase().includes('BUY');
                members.push({
                    ticket,
                    role: mRole,
                    memberKey: `${String(ticket)}:${mRole}`,
                    data: d,
                    pos: p,
                    price: Number(mt.price || 0),
                    adapter: ad,
                    entryAdapter: ad,
                    isBuy,
                    isPending: false,
                    isPoolMt: true
                });
                continue;
            }
            const p = isOrdEntry ? ui._asPositionLikeForOrd(d.ord) : d.pos;
            if (!p || p.isDraft || String(p.ticket) === '__DRAFT__') continue;
            const rawSide = String((isOrdEntry ? d.ord.type : p.type) || 'BUY').toUpperCase();
            const isBuy = rawSide.includes('BUY');
            if (isNetSplit) {
                const mRole = d.ord.netExitRole === 'sl' ? 'sl' : 'tp';
                const ad = d.line;
                members.push({
                    ticket,
                    role: mRole,
                    memberKey: `${String(ticket)}:${mRole}`,
                    data: d,
                    pos: p,
                    price: Number(d.ord.price || 0),
                    adapter: ad,
                    entryAdapter: ad,
                    isBuy,
                    isPending: false,
                    isNetSplit: true
                });
                continue;
            }
            const ad = isOrdEntry ? d.line : (d.posLine || d.line);
            members.push({
                ticket,
                role: 'pos',
                memberKey: `${String(ticket)}:pos`,
                data: d,
                pos: p,
                price: Number((isOrdEntry ? d.ord.price : (p.open_price || p.price_open || 0)) || 0),
                adapter: ad,
                entryAdapter: ad,
                isBuy,
                isPending: isOrdEntry,
            });
        }
        if (members.length === 0) return null;
        const uRank = (m) => (m.role === 'pos' ? (m.isPending ? 1 : 0) : (m.role === 'tp' ? 2 : (m.role === 'sl' ? 3 : 4)));
        members.sort((a, b) => {
            const ra = uRank(a);
            const rb = uRank(b);
            if (ra !== rb) return ra - rb;
            return b.price - a.price;
        });
        const stats = _computeClusterStats(ui, members, 'pos');
        const leader = members[0];
        return {
            key: 'universal:all',
            role: 'pos',
            isUniversal: true,
            ...stats,
            count: members.length,
            accent: _resolveClusterAccent('pos', stats),
            leaderTicket: leader.ticket,
            leaderAdapter: leader.adapter,
            tickets: members.map(m => String(m.ticket)),
            members,
        };
    }

    function _buildCandleOrdersBundle(ui, execHit) {
        if (!ui || !execHit || !Array.isArray(execHit.tickets) || !execHit.tickets.length) return null;
        const ticketSet = new Set(execHit.tickets.map(String));
        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const members = [];
        let buyLots = 0, sellLots = 0, buyCount = 0, sellCount = 0, execCount = 0, buyExec = 0, sellExec = 0, totalPnl = 0, buyPnl = 0, sellPnl = 0;
        for (const [ticket, d] of entries) {
            if (!d || d.destroyed || !ticketSet.has(String(ticket))) continue;
            const p = d.pos;
            if (!p) continue;
            const rawSide = String(p.type || 'BUY').toUpperCase();
            const isBuy = rawSide.includes('BUY');
            const lots = Number(p.lots || 0);
            if (isBuy) { buyLots += lots; buyCount++; }
            else { sellLots += lots; sellCount++; }
            execCount++;
            const memPnl = _getLivePosPnl(ui, p);
            totalPnl += memPnl;
            if (isBuy) { buyExec++; buyPnl += memPnl; }
            else { sellExec++; sellPnl += memPnl; }
            members.push({
                ticket,
                data: d,
                pos: p,
                price: Number(p.open_price || p.price_open || 0),
                adapter: d.posLine || null,
                entryAdapter: d.posLine || null,
                isBuy,
                isPending: false
            });
        }
        if (!members.length) return null;
        members.sort((a, b) => b.price - a.price);
        buyLots = Number(buyLots.toFixed(4));
        sellLots = Number(sellLots.toFixed(4));
        const totalLots = Number((buyLots + sellLots).toFixed(4));
        const isMixed = buyLots > 0 && sellLots > 0;
        const isBuy = buyLots >= sellLots;
        const leader = members[0];
        return {
            key: execHit.clusterKey || execHit.key || `candle:${execHit.barIdx}`,
            role: 'pos',
            isCandleGroup: true,
            candleBarIdx: execHit.barIdx,
            candleTickets: members.map(m => String(m.ticket)),
            isPending: false,
            execCount,
            buyExec,
            sellExec,
            pendingCount: 0,
            isBuy,
            isMixed,
            buyLots,
            sellLots,
            buyCount,
            sellCount,
            buyPnl: Number(buyPnl.toFixed(2)),
            sellPnl: Number(sellPnl.toFixed(2)),
            totalLots,
            count: members.length,
            totalPnl: Number(totalPnl.toFixed(2)),
            accent: isMixed ? '#475569' : (isBuy ? '#2962ff' : '#f23645'),
            mixedMeta: isMixed ? { buyLots, sellLots, buyCount, sellCount, buyPnl: Number(buyPnl.toFixed(2)), sellPnl: Number(sellPnl.toFixed(2)), buyExec, sellExec, count: members.length, isPending: false } : null,
            leaderTicket: leader.ticket,
            leaderAdapter: leader.adapter,
            tickets: members.map(m => String(m.ticket)),
            members
        };
    }

    const CLUSTER_ROLE_PRIORITY = { pos: 4, tp: 3, sl: 2, dyn: 1 };
    const CLUSTER_ROLE_ORDER = ['pos', 'tp', 'sl', 'dyn'];

    function _getMemberRole(bundle, mem) {
        return String((mem && mem.role) || (bundle && bundle.role) || 'pos');
    }

    function _getMemberKey(bundle, mem) {
        if (mem && mem.memberKey) return String(mem.memberKey);
        return `${String((mem && mem.ticket) || '')}:${_getMemberRole(bundle, mem)}`;
    }

    function _findBundleMember(bundle, mKey, fallbackTicket = null, fallbackRole = null) {
        if (!bundle || !Array.isArray(bundle.members)) return null;
        if (mKey != null && mKey !== '') {
            const kStr = String(mKey);
            const exact = bundle.members.find(x => _getMemberKey(bundle, x) === kStr);
            if (exact) return exact;
        }
        if (fallbackTicket != null && fallbackTicket !== '') {
            const tStr = String(fallbackTicket);
            if (fallbackRole != null && fallbackRole !== '') {
                const rStr = String(fallbackRole);
                const byTR = bundle.members.find(x => String(x.ticket) === tStr && _getMemberRole(bundle, x) === rStr);
                if (byTR) return byTR;
            }
            return bundle.members.find(x => String(x.ticket) === tStr) || null;
        }
        return null;
    }

    function _getMemberTargetPrice(ui, pos, d, role) {
        if (d && d.isMergedTargetEntry && d.mergedTarget) {
            return Number(d.mergedTarget.price || 0);
        }
        if (d && d.isPendingOrderData && d.ord && d.ord.reduceOnly && (d.ord.netExitRole === 'tp' || d.ord.netExitRole === 'sl')) {
            return Number(d.ord.price || 0);
        }
        if (!pos) return 0;
        if (role === 'tp') {
            return Number((d && d.pendingTpPrice != null ? d.pendingTpPrice : (ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(pos, 'tp') : pos.tp)) || 0);
        }
        if (role === 'sl') {
            return Number((d && d.pendingSlPrice != null ? d.pendingSlPrice : (ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(pos, 'sl') : pos.sl)) || 0);
        }
        if (role === 'dyn') {
            const r = ui._getDynamicSlRuleForPos ? ui._getDynamicSlRuleForPos(pos) : null;
            return Number((d && d.pendingDynSlPrice != null ? d.pendingDynSlPrice : (r && r.trigger_price)) || 0);
        }
        return 0;
    }

    function _computeClusterStats(ui, members, primaryRole = 'pos') {
        let buyLots = 0, sellLots = 0, buyCount = 0, sellCount = 0;
        let openBuyLots = 0, openSellLots = 0;
        let buyPnl = 0, sellPnl = 0, buyExec = 0, sellExec = 0;
        let execCount = 0, pendingCount = 0;
        const rolesSet = new Set();
        const roleCounts = { pos: 0, tp: 0, sl: 0, dyn: 0 };
        const roleLots = { pos: 0, tp: 0, sl: 0, dyn: 0 };
        const roleSeen = new Set();
        for (const m of members) {
            if (!m) continue;
            const mRole = _getMemberRole({ role: primaryRole }, m);
            rolesSet.add(mRole);
            const rk = `${mRole}:${String(m.ticket || '')}`;
            if (roleSeen.has(rk)) continue;
            roleSeen.add(rk);
            roleCounts[mRole] = (roleCounts[mRole] || 0) + 1;
            const d = m.data;
            const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : m.pos);
            const l = Number((p && p.lots) || (d && d.ord && d.ord.lots) || 0);
            roleLots[mRole] = Number(((roleLots[mRole] || 0) + l).toFixed(4));
        }
        const hasPosRole = roleCounts.pos > 0;
        const seenExposureTickets = new Set();
        for (const m of members) {
            if (!m) continue;
            const mRole = _getMemberRole({ role: primaryRole }, m);
            if (hasPosRole && mRole !== 'pos') continue;
            const tKey = String(m.ticket || '');
            if (seenExposureTickets.has(tKey)) continue;
            seenExposureTickets.add(tKey);
            const d = m.data;
            const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : m.pos);
            const memPend = Boolean(m.isPending || (d && d.isPendingOrderData && d.ord && !d.pos));
            const l = Number((p && p.lots) || (d && d.ord && d.ord.lots) || 0);
            const mpnl = (memPend || mRole !== 'pos') ? 0 : _getLivePosPnl(ui, p);
            if (memPend) pendingCount++;
            else execCount++;
            if (m.isBuy) {
                buyLots += l; buyCount++;
                if (!memPend && mRole === 'pos') { openBuyLots += l; buyExec++; buyPnl += mpnl; }
            } else {
                sellLots += l; sellCount++;
                if (!memPend && mRole === 'pos') { openSellLots += l; sellExec++; sellPnl += mpnl; }
            }
        }
        const useOpenOnly = execCount > 0 && pendingCount > 0 && hasPosRole;
        const effBuyLots = Number((useOpenOnly ? openBuyLots : buyLots).toFixed(4));
        const effSellLots = Number((useOpenOnly ? openSellLots : sellLots).toFixed(4));
        const roles = Array.from(rolesSet).sort((a, b) => (CLUSTER_ROLE_ORDER.indexOf(a) - CLUSTER_ROLE_ORDER.indexOf(b)));
        const hasMixedRoles = roles.length > 1;
        const isStopPair = roles.length === 2 && rolesSet.has('sl') && rolesSet.has('dyn');
        buyLots = effBuyLots;
        sellLots = effSellLots;
        buyPnl = Number(buyPnl.toFixed(2));
        sellPnl = Number(sellPnl.toFixed(2));
        const totalLots = Number((buyLots + sellLots).toFixed(4));
        const totalPnl = Number((buyPnl + sellPnl).toFixed(2));
        const isMixed = buyLots > 0 && sellLots > 0;
        const isBuy = buyLots >= sellLots;
        const isPending = seenExposureTickets.size > 0 && execCount === 0 && pendingCount > 0;
        const hasMixedTypes = execCount > 0 && pendingCount > 0;
        const mixedMeta = isMixed ? {
            buyLots, sellLots, buyCount, sellCount,
            buyPnl, sellPnl, totalPnl, buyExec, sellExec,
            count: members.length, isPending, role: primaryRole,
            ratio: Math.min(0.76, Math.max(0.24, String('+' + buyLots).length / Math.max(1, String(`+${buyLots}/-${sellLots}`).length)))
        } : null;
        return {
            roles, roleCounts, roleLots, hasMixedRoles, isStopPair, uniqueTicketCount: seenExposureTickets.size,
            isMixed, isBuy, isPending, hasMixedTypes, execCount, pendingCount,
            buyLots, sellLots, buyCount, sellCount, buyExec, sellExec,
            buyPnl, sellPnl, totalLots, totalPnl, mixedMeta
        };
    }

    function _resolveClusterAccent(primaryRole, stats) {
        if (primaryRole === 'tp') return '#089981';
        if (primaryRole === 'sl') return '#f97316';
        if (primaryRole === 'dyn') return '#8b5cf6';
        if (stats && stats.isMixed) return '#475569';
        return (stats && stats.isBuy) ? '#2962ff' : '#f23645';
    }

    function _formatClusterRoleTag(bundle, pendingLabel = 'ORD') {
        if (!bundle) return '';
        if (bundle.isStopPair) return 'SL·Dyn';
        if (bundle.hasMixedRoles && Array.isArray(bundle.roles)) {
            const rc = bundle.roleCounts || null;
            return bundle.roles.map((r) => {
                const n = rc ? Number(rc[r] || 0) : 0;
                const lbl = r === 'dyn' ? 'Dyn' : (r === 'pos' ? (bundle.isPending ? pendingLabel : 'Pos') : r.toUpperCase());
                return n > 0 ? `${n} ${lbl}` : lbl;
            }).join(' · ');
        }
        return bundle.role === 'tp' ? 'TP' : (bundle.role === 'sl' ? 'SL' : (bundle.role === 'dyn' ? 'Dyn' : (bundle.isPending ? pendingLabel : '')));
    }

    function _refreshClusterBundleFromEntries(ui, bundle) {
        if (!ui || !bundle || !Array.isArray(bundle.members)) return null;
        if (bundle.isUniversal) return _buildUniversalAllOrdersBundle(ui);
        if (bundle.isCandleGroup && Array.isArray(bundle.candleTickets)) {
            return _buildCandleOrdersBundle(ui, { key: bundle.key, barIdx: bundle.candleBarIdx, tickets: bundle.candleTickets });
        }
        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const entryMap = new Map(entries.map(([t, d]) => [String(t), d]));
        const fallbackRole = String(bundle.role || 'pos');
        const liveMembers = [];
        for (const m of bundle.members) {
            const d = entryMap.get(String(m.ticket));
            if (!d || d.destroyed) continue;
            const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : m.pos);
            if (!p) continue;
            const mRole = _getMemberRole(bundle, m);
            const ad = mRole === 'tp' ? d.tpLine : (mRole === 'sl' ? d.slLine : (mRole === 'dyn' ? d.dynSlLine : (d.posLine || d.line)));
            if ((mRole === 'tp' || mRole === 'sl' || mRole === 'dyn') && !ad) continue;
            const mb = m.isBuy != null ? Boolean(m.isBuy) : String(p.type || (d.ord && d.ord.type) || 'BUY').toUpperCase().includes('BUY');
            const memPend = Boolean(m.isPending || (d && d.isPendingOrderData && d.ord && !d.pos));
            liveMembers.push({
                ...m,
                role: mRole,
                memberKey: `${String(m.ticket)}:${mRole}`,
                isBuy: mb,
                isPending: memPend,
                data: d,
                pos: p,
                adapter: ad || m.adapter,
                entryAdapter: d.posLine || d.line || m.entryAdapter,
            });
        }
        if (liveMembers.length < 2) return null;
        const liveLeader = _findBundleMember({ role: fallbackRole, members: liveMembers }, bundle.leaderMemberKey, bundle.leaderTicket, bundle.leaderRole || fallbackRole) || liveMembers[0];
        const primaryRole = _getMemberRole(bundle, liveLeader);
        const stats = _computeClusterStats(ui, liveMembers, primaryRole);
        const isPend = bundle.isLeftSide ? (primaryRole === 'pos' && stats.isPending) : stats.isPending;
        return {
            ...bundle,
            ...stats,
            role: primaryRole,
            leaderRole: primaryRole,
            leaderMemberKey: _getMemberKey({ role: primaryRole }, liveLeader),
            isPending: isPend,
            accent: _resolveClusterAccent(primaryRole, stats),
            count: liveMembers.length,
            leaderTicket: String(liveLeader.ticket),
            leaderAdapter: liveLeader.adapter || bundle.leaderAdapter,
            tickets: liveMembers.map(m => String(m.ticket)),
            members: liveMembers,
        };
    }

    function _findLiveClusterForTicket(ui, ticket, preferredKey = null, preferredRole = null) {
        if (!ui || ticket == null) return null;
        const tStr = String(ticket);
        let cand = (preferredKey && ui._tvAllEntryClustersByKey) ? ui._tvAllEntryClustersByKey.get(String(preferredKey)) : null;
        if (!cand && preferredRole && ui._tvAllClusterByTicketRole) {
            cand = ui._tvAllClusterByTicketRole.get(`${tStr}:${String(preferredRole)}`) || null;
        }
        if (!cand && ui._tvAllClusterActiveByTicket) {
            cand = ui._tvAllClusterActiveByTicket.get(tStr) || null;
        }
        if (!cand && ui._tvAllClusterByTicketRole) {
            for (const r of CLUSTER_ROLE_ORDER) {
                const c = ui._tvAllClusterByTicketRole.get(`${tStr}:${r}`);
                if (c) { cand = c; break; }
            }
        }
        if (!cand) return null;
        const live = _refreshClusterBundleFromEntries(ui, cand);
        if (!live || !live.members.some(m => String(m.ticket) === tStr)) return null;
        return live;
    }

    function buildEntryClusters(ui, rawItems, expandedKey) {
        const byAdapter = new Map();
        const byTicketRole = new Map();
        const activeByTicket = new Map();
        const byKey = new Map();
        const hiddenAdapters = new Set();
        const hiddenPeers = new Set();
        const allClustersByKey = new Map();
        const buckets = new Map();
        const focusedT = ui && ui._focusedOrderTicket != null ? String(ui._focusedOrderTicket) : null;

        for (const it of rawItems) {
            if (!it || it.isDraft || !it.adapter) continue;
            if (it.role !== 'pos' && it.role !== 'tp' && it.role !== 'sl' && it.role !== 'dyn') continue;
            const bKey = it.isLeftSide ? 'L' : 'R';
            if (!buckets.has(bKey)) buckets.set(bKey, []);
            buckets.get(bKey).push(it);
        }

        const scoreItem = (m) => {
            const isFoc = focusedT && String(m.ticket) === focusedT ? 1 : 0;
            const rw = CLUSTER_ROLE_PRIORITY[String(m.role || 'pos')] || 0;
            const lots = Number((m.pos && m.pos.lots) || (m.data && m.data.ord && m.data.ord.lots) || 0);
            const numT = Number(m.ticket) || 0;
            return isFoc * 1e15 + rw * 1e12 + lots * 1e9 + numT;
        };

        for (const items of buckets.values()) {
            if (items.length < 2) continue;
            items.sort((a, b) => {
                if (a.y !== b.y) return a.y - b.y;
                const ra = CLUSTER_ROLE_PRIORITY[String(a.role || 'pos')] || 0;
                const rb = CLUSTER_ROLE_PRIORITY[String(b.role || 'pos')] || 0;
                if (ra !== rb) return rb - ra;
                const pa = Number((a.pos && a.pos.open_price) || 0);
                const pb = Number((b.pos && b.pos.open_price) || 0);
                if (pa !== pb) return pb - pa;
                return String(a.ticket).localeCompare(String(b.ticket));
            });
            const groups = [];
            let cur = [items[0]];
            for (let i = 1; i < items.length; i++) {
                if (Math.abs(items[i].y - items[i - 1].y) <= 23 && Math.abs(items[i].y - cur[0].y) <= 32) {
                    cur.push(items[i]);
                } else {
                    groups.push(cur);
                    cur = [items[i]];
                }
            }
            groups.push(cur);
            const pickGroupLeaderY = (grp) => {
                let best = grp[0];
                let bestScore = -1;
                for (const m of grp) {
                    const score = scoreItem(m);
                    if (score > bestScore) { bestScore = score; best = m; }
                }
                return best.y;
            };
            const isGroupMixed = (grp) => {
                let b = false, s = false;
                for (const m of grp) { if (m.isBuy) b = true; else s = true; if (b && s) return true; }
                return false;
            };
            let mergedOverlap = true;
            while (mergedOverlap && groups.length > 1) {
                mergedOverlap = false;
                groups.sort((ga, gb) => pickGroupLeaderY(ga) - pickGroupLeaderY(gb));
                for (let gi = 0; gi < groups.length - 1;) {
                    const ga = groups[gi];
                    const gb = groups[gi + 1];
                    const minSep = (isGroupMixed(ga) || isGroupMixed(gb)) ? 34 : 23;
                    if (Math.abs(pickGroupLeaderY(gb) - pickGroupLeaderY(ga)) < minSep) {
                        ga.push(...gb);
                        groups.splice(gi + 1, 1);
                        mergedOverlap = true;
                    } else {
                        gi++;
                    }
                }
            }

            for (const g of groups) {
                if (g.length < 2) continue;

                const isLeftSide = Boolean(g[0].isLeftSide);
                let leader = g[0];
                let bestScore = -1;
                for (const m of g) {
                    const score = scoreItem(m);
                    if (score > bestScore) {
                        bestScore = score;
                        leader = m;
                    }
                }
                const leaderRole = String(leader.role || g[0].role || 'pos');
                const members = g.map(m => {
                    const mRole = String(m.role || 'pos');
                    const d = m.data;
                    const memPend = Boolean(m.isPending || (d && d.isPendingOrderData && d.ord && !d.pos));
                    return {
                        ticket: String(m.ticket),
                        role: mRole,
                        memberKey: `${String(m.ticket)}:${mRole}`,
                        isBuy: Boolean(m.isBuy),
                        isPending: memPend,
                        data: d,
                        pos: m.pos,
                        adapter: m.adapter,
                        entryAdapter: (d && (d.posLine || d.line)) || m.adapter,
                        y: m.y,
                    };
                });
                const stats = _computeClusterStats(ui, members, leaderRole);
                const roleSig = stats.roles.join('+');
                const keyParts = members.map(m => m.memberKey).sort();
                const key = `${isLeftSide ? 'L' : 'R'}:${roleSig}:${keyParts.join(',')}`;
                const accent = _resolveClusterAccent(leaderRole, stats);
                const isPending = isLeftSide && stats.isPending;
                if (stats.mixedMeta) stats.mixedMeta.isPending = isPending;
                const bundle = {
                    key,
                    role: leaderRole,
                    leaderRole,
                    leaderMemberKey: `${String(leader.ticket)}:${leaderRole}`,
                    accent,
                    isLeftSide,
                    ...stats,
                    isPending,
                    leaderTicket: String(leader.ticket),
                    leaderAdapter: leader.adapter,
                    count: members.length,
                    tickets: members.map(m => String(m.ticket)).sort(),
                    members,
                };
                allClustersByKey.set(key, bundle);
                if (expandedKey && String(expandedKey) === key) {
                    continue;
                }
                byKey.set(key, bundle);
                byAdapter.set(leader.adapter, bundle);
                byTicketRole.set(`${leader.ticket}:${leaderRole}`, bundle);
                if (leaderRole === 'pos') activeByTicket.set(String(leader.ticket), bundle);
                for (const m of members) {
                    if (m.adapter !== leader.adapter) {
                        hiddenAdapters.add(m.adapter);
                        if (m.role === 'pos') hiddenPeers.add(String(m.ticket));
                    }
                }
            }
        }
        return { byAdapter, byTicketRole, activeByTicket, byKey, hiddenAdapters, hiddenPeers, allClustersByKey };
    }

    async function _executeSingleClusterMemberClose(ui, bundle, mem) {
        if (!ui || !mem) return false;
        const d = mem.data;
        const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : mem.pos);
        if (!p || !window.TradingEngine) return false;
        const role = _getMemberRole(bundle, mem);
        try {
            if (role === 'pos') {
                const memPend = Boolean(mem.isPending || (bundle && bundle.isPending) || (d && d.isPendingOrderData && d.ord && !d.pos));
                if (memPend && d && d.ord) {
                    if (typeof window.TradingEngine.cancelOrder === 'function') {
                        await window.TradingEngine.cancelOrder({ ticket: d.ord.ticket, accountId: d.ord.account_id });
                    } else if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                        await window.PaperTrading.cancelOrder(d.ord.ticket);
                    }
                } else if (d && d.pos && typeof window.TradingEngine.closePosition === 'function') {
                    await window.TradingEngine.closePosition({ ticket: d.pos.ticket, accountId: d.pos.account_id });
                }
            } else if (d && d.isMergedTargetEntry && d.mergedTarget && typeof window.TradingEngine.deleteMergedTarget === 'function') {
                await window.TradingEngine.deleteMergedTarget({ id: d.mergedTarget.id, symbol: d.mergedTarget.symbol, accountId: d.mergedTarget.account_id || d.mergedTarget.accountId });
            } else if (d && d.isPendingOrderData && d.ord && d.ord.reduceOnly && (d.ord.netExitRole === 'tp' || d.ord.netExitRole === 'sl')) {
                if (typeof window.TradingEngine.cancelOrder === 'function') {
                    await window.TradingEngine.cancelOrder({ ticket: d.ord.ticket, accountId: d.ord.account_id });
                } else if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                    await window.PaperTrading.cancelOrder(d.ord.ticket);
                }
            } else if ((role === 'tp' || role === 'sl') && typeof window.TradingEngine.modifyOrder === 'function' && d && d.isPendingOrderData && d.ord) {
                await window.TradingEngine.modifyOrder({ ticket: d.ord.ticket, accountId: d.ord.account_id, [role]: 0 });
            } else if ((role === 'tp' || role === 'sl') && typeof window.TradingEngine.modifyPosition === 'function') {
                await window.TradingEngine.modifyPosition({ ticket: p.ticket, accountId: p.account_id, [role]: 0 });
            } else if (role === 'dyn' && typeof window.TradingEngine.deleteDynamicSlRule === 'function') {
                await window.TradingEngine.deleteDynamicSlRule(p.ticket, p.account_id, p.symbol);
            }
            if (typeof ui.logActivity === 'function') {
                const isPendLog = Boolean(mem.isPending || (bundle && bundle.isPending) || (d && d.isPendingOrderData && d.ord && !d.pos));
                const act = role === 'pos' ? (isPendLog ? 'Order Cancelled' : 'Position Closed') : 'Position Modified';
                ui.logActivity(act, `#${p.ticket}${role !== 'pos' ? ` ${role.toUpperCase()} Cleared` : ''}`);
            }
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            return true;
        } catch (err) {
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(`Action failed: ${String((err && err.message) || err)}`, 'error');
            }
            return false;
        }
    }

    async function _runConcurrentPool(items, concurrency, fn) {
        const list = Array.isArray(items) ? items : [];
        let idx = 0;
        const workers = Array.from({ length: Math.min(Math.max(1, concurrency), list.length) }, async () => {
            while (idx < list.length) {
                const i = idx++;
                try { await fn(list[i], i); } catch (_) {}
            }
        });
        await Promise.all(workers);
    }

    async function _closeClusterOrders(ui, bundle) {
        if (!ui || !bundle || !Array.isArray(bundle.members) || bundle.members.length === 0) return;
        try {
            // Pipelined 4-worker pool keeps MT5 terminal saturated without bursting 98 x 15s WS timeouts simultaneously
            await _runConcurrentPool(bundle.members, 4, async (m) => {
                const d = m.data;
                const memPend = Boolean(m.isPending || bundle.isPending || (d && d.isPendingOrderData && d.ord && !d.pos));
                if (memPend && d && d.ord) {
                    if (window.TradingEngine && typeof window.TradingEngine.cancelOrder === 'function') {
                        return window.TradingEngine.cancelOrder({ ticket: d.ord.ticket, accountId: d.ord.account_id });
                    }
                    if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                        return window.PaperTrading.cancelOrder(d.ord.ticket);
                    }
                } else if (d && d.pos && window.TradingEngine && typeof window.TradingEngine.closePosition === 'function') {
                    return window.TradingEngine.closePosition({ ticket: d.pos.ticket, accountId: d.pos.account_id });
                }
                return null;
            });
            if (typeof ui.logActivity === 'function') {
                ui.logActivity(bundle.isPending ? 'Orders Cancelled' : 'Batch Closed', `×${bundle.count}`);
            }
            ui._mobileClusterKey = null;
            ui._hoveredClusterKey = null;
            ui._touchHoverPinned = false;
            if (ui._tvExpandedClusterKey === bundle.key) ui._tvExpandedClusterKey = null;
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (window.MT5API && typeof window.MT5API.fetchFleetMirrorSnapshot === 'function') {
                setTimeout(() => window.MT5API.fetchFleetMirrorSnapshot().catch(() => {}), 250);
            }
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
        } catch (err) {
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(`Cluster action failed: ${String((err && err.message) || err)}`, 'error');
            }
        }
    }

    async function _executePickerBatchCloseOrClear(ui, bundle) {
        if (!ui || !bundle || !Array.isArray(bundle.members) || bundle.members.length === 0) return;
        const role = String(bundle.role || 'pos');
        if (!bundle.hasMixedRoles && role === 'pos') {
            await _closeClusterOrders(ui, bundle);
            return;
        }
        try {
            if (window.TradingEngine) {
                await _runConcurrentPool(bundle.members, 4, async (m) => {
                    const md = m && m.data;
                    const mp = (md && md.pos) ? md.pos : ((md && md.ord) ? ui._asPositionLikeForOrd(md.ord) : (m && m.pos));
                    if (!mp) return null;
                    const mRole = _getMemberRole(bundle, m);
                    if (mRole === 'pos') {
                        const memPend = Boolean(m.isPending || bundle.isPending || (md && md.isPendingOrderData && md.ord && !md.pos));
                        if (memPend && md && md.ord) {
                            if (typeof window.TradingEngine.cancelOrder === 'function') {
                                return window.TradingEngine.cancelOrder({ ticket: md.ord.ticket, accountId: md.ord.account_id });
                            }
                            if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                                return window.PaperTrading.cancelOrder(md.ord.ticket);
                            }
                        } else if (md && md.pos && typeof window.TradingEngine.closePosition === 'function') {
                            return window.TradingEngine.closePosition({ ticket: md.pos.ticket, accountId: md.pos.account_id });
                        }
                        return null;
                    }
                    if (md && md.isMergedTargetEntry && md.mergedTarget && typeof window.TradingEngine.deleteMergedTarget === 'function') {
                        return window.TradingEngine.deleteMergedTarget({ id: md.mergedTarget.id, symbol: md.mergedTarget.symbol, accountId: md.mergedTarget.account_id || md.mergedTarget.accountId });
                    }
                    if (md && md.isPendingOrderData && md.ord && md.ord.reduceOnly && (md.ord.netExitRole === 'tp' || md.ord.netExitRole === 'sl')) {
                        if (typeof window.TradingEngine.cancelOrder === 'function') {
                            return window.TradingEngine.cancelOrder({ ticket: md.ord.ticket, accountId: md.ord.account_id });
                        }
                        if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                            return window.PaperTrading.cancelOrder(md.ord.ticket);
                        }
                    }
                    if (mRole === 'tp' || mRole === 'sl') {
                        const patch = mRole === 'tp' ? { tp: 0 } : { sl: 0 };
                        if (md && md.isPendingOrderData && md.ord && typeof window.TradingEngine.modifyOrder === 'function') {
                            return window.TradingEngine.modifyOrder({ ticket: md.ord.ticket, accountId: md.ord.account_id, ...patch });
                        }
                        return window.TradingEngine.modifyPosition({ ticket: mp.ticket, accountId: mp.account_id, ...patch });
                    }
                    if (mRole === 'dyn' && typeof window.TradingEngine.deleteDynamicSlRule === 'function') {
                        return window.TradingEngine.deleteDynamicSlRule(mp.ticket, mp.account_id, mp.symbol);
                    }
                    return null;
                });
            }
            const tag = _formatClusterRoleTag(bundle) || role.toUpperCase();
            if (typeof ui.logActivity === 'function') ui.logActivity('Batch Cluster Clear', `×${bundle.count} ${tag}`);
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (window.MT5API && typeof window.MT5API.fetchFleetMirrorSnapshot === 'function') {
                setTimeout(() => window.MT5API.fetchFleetMirrorSnapshot().catch(() => {}), 250);
            }
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
        } catch (err) {
            if (window.FyersAPI && typeof window.FyersAPI.showToast === 'function') {
                window.FyersAPI.showToast(`Cluster clear failed: ${String((err && err.message) || err)}`, 'error');
            }
        }
    }

    function formatClusterQty(bundle) {
        if (!bundle) return '';
        if (bundle.isMixed) return `+${bundle.buyLots} -${bundle.sellLots}`;
        return `${bundle.buyLots > 0 ? '+' : '-'}${bundle.totalLots}`;
    }

    function _computeMemberLivePnl(ui, bundle, mem) {
        const d = mem && mem.data;
        const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : (mem && mem.pos)) || {};
        const mRole = _getMemberRole(bundle, mem);
        if (mRole === 'tp' || mRole === 'sl' || mRole === 'dyn') {
            const px = _getMemberTargetPrice(ui, p, d, mRole);
            return (px > 0 && ui._estimatePositionPnlAtPrice) ? Number(ui._estimatePositionPnlAtPrice(p, px) || 0) : 0;
        }
        const isPend = Boolean((mem && mem.isPending) || (bundle && !bundle.hasMixedRoles && bundle.isPending) || (d && d.isPendingOrderData && d.ord && !d.pos));
        return isPend ? 0 : _getLivePosPnl(ui, p);
    }

    function _filterAndSortClusterMembers(ui, bundle) {
        if (!bundle || !Array.isArray(bundle.members)) return { members: [], bundle, winCount: 0, lossCount: 0, curFilter: 'all', pnlFilter: 'all', sortMode: 'default', query: '' };
        const canBS = Boolean(bundle.isMixed);
        const canPend = Boolean(bundle.isUniversal && bundle.pendingCount > 0 && bundle.execCount > 0);
        const curFilter = ((canBS && (ui._clusterSideFilter === 'buy' || ui._clusterSideFilter === 'sell')) || (canPend && ui._clusterSideFilter === 'pending'))
            ? ui._clusterSideFilter
            : 'all';
        const showExtra = Boolean(bundle.count >= 5 || bundle.isUniversal);
        const pnlFilter = (showExtra && (ui._clusterPnlFilter === 'win' || ui._clusterPnlFilter === 'loss')) ? ui._clusterPnlFilter : 'all';
        const sortMode = (showExtra && (ui._clusterSortMode === 'pnl_desc' || ui._clusterSortMode === 'pnl_asc')) ? ui._clusterSortMode : 'default';
        const query = showExtra ? String(ui._clusterSearchText || '').trim().toLowerCase() : '';

        let sideMembers = curFilter === 'all'
            ? bundle.members
            : bundle.members.filter((mem) => {
                if (curFilter === 'pending') return Boolean(mem.isPending || (mem.data && mem.data.isPendingOrderData && mem.data.ord && !mem.data.pos));
                const p = mem.pos || {};
                const mb = mem.isBuy != null ? Boolean(mem.isBuy) : String(p.type || 'BUY').toUpperCase().includes('BUY');
                return curFilter === 'buy' ? mb : !mb;
            });

        let winCount = 0, lossCount = 0;
        const hasPosInSide = sideMembers.some(m => _getMemberRole(bundle, m) === 'pos');
        for (const mem of sideMembers) {
            const mRole = _getMemberRole(bundle, mem);
            if (hasPosInSide && mRole !== 'pos') continue;
            const memPend = Boolean(mem.isPending || bundle.isPending || (mem.data && mem.data.isPendingOrderData && mem.data.ord && !mem.data.pos));
            if (memPend) continue;
            const pnl = _computeMemberLivePnl(ui, bundle, mem);
            if (pnl >= 0) winCount++;
            else lossCount++;
        }

        let out = sideMembers.filter((mem) => {
            const mRole = _getMemberRole(bundle, mem);
            if (pnlFilter !== 'all') {
                if (hasPosInSide && mRole !== 'pos') return false;
                const memPend = Boolean(mem.isPending || bundle.isPending || (mem.data && mem.data.isPendingOrderData && mem.data.ord && !mem.data.pos));
                if (memPend) return false;
                const pnl = _computeMemberLivePnl(ui, bundle, mem);
                if (pnlFilter === 'win' && pnl < 0) return false;
                if (pnlFilter === 'loss' && pnl >= 0) return false;
            }
            if (query) {
                const p = (mem.data && mem.data.pos) || (mem.data && mem.data.ord) || mem.pos || {};
                const tStr = String(mem.ticket || '').toLowerCase();
                const pxStr = String(p.open_price || p.price || '').toLowerCase();
                const cmt = String(p.comment || '').toLowerCase();
                const typ = String(p.type || p.orderType || '').toLowerCase();
                if (!tStr.includes(query) && !pxStr.includes(query) && !cmt.includes(query) && !typ.includes(query)) return false;
            }
            return true;
        });

        if (sortMode !== 'default' && out.length > 1) {
            out = [...out].sort((a, b) => {
                const pa = _computeMemberLivePnl(ui, bundle, a);
                const pb = _computeMemberLivePnl(ui, bundle, b);
                return sortMode === 'pnl_desc' ? (pb - pa) : (pa - pb);
            });
        }

        const stats = _computeClusterStats(ui, out, bundle.role);
        const effBundle = {
            ...bundle,
            ...stats,
            key: `${bundle.key}:${curFilter}:${pnlFilter}`,
            accent: _resolveClusterAccent(bundle.role, stats),
            count: out.length,
            tickets: out.map(m => String(m.ticket)),
            members: out,
        };
        return { members: out, bundle: effBundle, winCount, lossCount, curFilter, pnlFilter, sortMode, query, showExtra };
    }

    function subsetClusterBundle(bundle, dir = 'all', ui = null) {
        if (!bundle || !Array.isArray(bundle.members)) return bundle;
        const d = String(dir || 'all').toLowerCase();
        if (d !== 'buy' && d !== 'sell' && d !== 'pending' && d !== 'pos' && d !== 'exits') return bundle;
        const members = bundle.members.filter((m) => {
            const mRole = _getMemberRole(bundle, m);
            if (d === 'pos') return mRole === 'pos';
            if (d === 'exits') return mRole !== 'pos';
            const memPend = Boolean(m.isPending || (m.data && m.data.isPendingOrderData && m.data.ord && !m.data.pos));
            if (d === 'pending') return memPend;
            const p = (m.data && m.data.pos) || m.pos || (m.data && m.data.ord);
            const mb = m.isBuy != null ? Boolean(m.isBuy) : String((p && p.type) || 'BUY').toUpperCase().includes('BUY');
            return d === 'buy' ? mb : !mb;
        });
        if (members.length === 0) return null;
        const stats = _computeClusterStats(ui, members, bundle.role);
        return {
            ...bundle,
            ...stats,
            key: `${bundle.key}:${d}`,
            accent: _resolveClusterAccent(bundle.role, stats),
            count: members.length,
            tickets: members.map(m => String(m.ticket)),
            members,
        };
    }

    function formatClusterLabel(ui, subj, role, overridePx = null) {
        if (!ui || !subj || !ui._getActiveClusterBundle) return null;
        const b = ui._getActiveClusterBundle(subj.ticket, role);
        if (!b) return null;
        if (b.isHybridPoolCreateBundle && b.pending) {
            const pend = b.pending;
            const px = Number(overridePx > 0 ? overridePx : pend.nextPrice || 0);
            const lots = Math.round(Number(pend.hybridPoolLots || b.totalLots || 0) * 1e6) / 1e6;
            const tot = px > 0 ? _estimateHybridPoolCreatePnl(ui, pend, px) : 0;
            const pnlStr = typeof ui._fmtPnl === 'function'
                ? ui._fmtPnl(tot, role === 'tp')
                : `${(role === 'tp' ? tot >= 0 : tot > 0.004) ? '+' : '-'}$${Math.abs(tot).toFixed(2)}`;
            if (role === 'dyn') {
                const rawTf = pend.dynTf || (ui._getDefaultDynamicSlTimeframe ? ui._getDefaultDynamicSlTimeframe(subj).timeframe : '15');
                const tfLbl = typeof ui._formatDynTfLabel === 'function' ? ui._formatDynTfLabel(rawTf) : `${rawTf}m`;
                return `⚡ ${tfLbl} · ${lots} (${pnlStr})`;
            }
            return `POOL ${role === 'tp' ? 'TP' : 'SL'} · ${lots} (${pnlStr})`;
        }
        const cSym = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
        if (b.hasMixedRoles) {
            const useLivePos = b.roles && b.roles.includes('pos') && !b.isPending && !(overridePx > 0);
            const tot = useLivePos ? Number(b.totalPnl || 0) : sumClusterTargetPnl(ui, b, role, overridePx);
            const hasPos = Boolean(b.roles && b.roles.includes('pos'));
            const sign = (role === 'tp' || hasPos) ? (tot >= 0 ? '+' : '-') : (tot > 0.004 ? '+' : '-');
            let icon = '';
            if (typeof ui._getTargetStealthMode === 'function' && Array.isArray(b.members)) {
                let anyGap = false, anyHid = false, anyArm = false;
                for (const m of b.members) {
                    const mRole = _getMemberRole(b, m);
                    if (mRole === 'pos') continue;
                    const mp = (m && m.data && m.data.pos) || (m && m.pos);
                    if (!mp) continue;
                    const sField = mRole === 'dyn' ? 'sl' : mRole;
                    const md = ui._getTargetStealthMode(mp, sField);
                    if (md === 'gapped') anyGap = true;
                    else if (md === 'hidden' || (mRole === 'dyn' && ui._getDynamicSlRuleForPos && (ui._getDynamicSlRuleForPos(mp) || {}).stealth)) anyHid = true;
                    else if (md === 'armed') anyArm = true;
                }
                icon = anyGap ? ' ⚠️' : (anyHid ? ' 🥷' : (anyArm ? ' 🛡️' : ''));
            }
            if (b.isStopPair) {
                return `×${b.count} SL·⚡${icon} ${sign}${cSym}${Math.abs(tot).toFixed(2)}`;
            }
            const tag = _formatClusterRoleTag(b, 'ORD');
            return b.hasMixedRoles && b.roleCounts ? `${tag}${icon} ${sign}${cSym}${Math.abs(tot).toFixed(2)}` : `×${b.count} ${tag}${icon} ${sign}${cSym}${Math.abs(tot).toFixed(2)}`;
        }
        if (role === 'pos') {
            const tpnl = Number(b.totalPnl || 0);
            return `×${b.count} ${tpnl >= 0 ? '+' : '-'}${cSym}${Math.abs(tpnl).toFixed(2)}`;
        }
        if (role === 'tp' || role === 'sl') {
            const tot = sumClusterTargetPnl(ui, b, role, overridePx);
            const sign = (role === 'tp' ? tot >= 0 : tot > 0.004) ? '+' : '-';
            let icon = '';
            if (typeof ui._getTargetStealthMode === 'function' && Array.isArray(b.members)) {
                let anyGap = false, anyHid = false, anyArm = false;
                for (const m of b.members) {
                    const mp = (m && m.data && m.data.pos) || (m && m.pos);
                    if (!mp) continue;
                    const md = ui._getTargetStealthMode(mp, role);
                    if (md === 'gapped') anyGap = true;
                    else if (md === 'hidden') anyHid = true;
                    else if (md === 'armed') anyArm = true;
                }
                icon = anyGap ? ' ⚠️' : (anyHid ? ' 🥷' : (anyArm ? ' 🛡️' : ''));
            }
            return `×${b.count}${icon} ${sign}${cSym}${Math.abs(tot).toFixed(2)}`;
        }
        if (role === 'dyn') {
            const rule = ui._getDynamicSlRuleForPos ? ui._getDynamicSlRuleForPos(subj) : null;
            const tfRaw = (rule && rule.timeframe) || (ui._getDefaultDynamicSlTimeframe ? ui._getDefaultDynamicSlTimeframe(subj).timeframe : '1');
            const tfLbl = ui._formatDynTfLabel ? ui._formatDynTfLabel(tfRaw) : tfRaw;
            const tot = sumClusterTargetPnl(ui, b, 'dyn', overridePx);
            const anyHid = Array.isArray(b.members) && b.members.some(m => {
                const mp = (m && m.data && m.data.pos) || (m && m.pos);
                const dr = mp && ui._getDynamicSlRuleForPos ? ui._getDynamicSlRuleForPos(mp) : null;
                return Boolean((dr && dr.stealth) || (mp && ui._getTargetStealthMode && ui._getTargetStealthMode(mp, 'sl') === 'hidden'));
            });
        return `×${b.count} ⚡${anyHid ? '🥷' : ''}${tfLbl} ${(tot > 0.004 ? '+' : '-')}${cSym}${Math.abs(tot).toFixed(2)}`;
        }
        return null;
    }

    function fmtCompactTgt(ui, subj, field, pnl, isOrd = false, ruleOverride = null) {
        const cSym = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
        const sign = field === 'tp' ? (pnl >= 0 ? '+' : '-') : (pnl > 0.004 ? '+' : '-');
        const val = `${sign}${cSym}${Math.abs(pnl).toFixed(2)}`;
        if (field === 'dyn') {
            const r = ruleOverride || (ui && ui._getDynamicSlRuleForPos ? ui._getDynamicSlRuleForPos(subj) : null);
            const sm = ui && ui._getTargetStealthMode ? ui._getTargetStealthMode(subj, 'sl') : 'mt5';
            const hid = Boolean((r && r.stealth) || sm === 'hidden');
            return `⚡${hid ? '🥷' : (sm === 'armed' ? '🛡️' : '')} ${val}`;
        }
        const m = isOrd
            ? (ui && ui._getPendingOrderTargetMode ? ui._getPendingOrderTargetMode(subj, field) : 'mt5')
            : (ui && ui._getTargetStealthMode ? ui._getTargetStealthMode(subj, field) : 'mt5');
        return `${m === 'gapped' ? '⚠️ ' : (m === 'hidden' ? '🥷 ' : (m === 'armed' ? '🛡️ ' : ''))}${val}`;
    }

    function sumClusterTargetPnl(ui, bundle, role, overridePrice = null) {
        if (!ui || !bundle || !Array.isArray(bundle.members)) return 0;
        if (bundle.hasMixedRoles) {
            const hasPosRole = Array.isArray(bundle.roles) && bundle.roles.includes('pos') && !(overridePrice > 0);
            const perTicket = new Map();
            for (const m of bundle.members) {
                const mRole = _getMemberRole(bundle, m);
                if (hasPosRole && mRole !== 'pos') continue;
                const mp = (m && m.data && m.data.pos) ? m.data.pos : (m && m.pos);
                if (!mp) continue;
                const tKey = String(m.ticket || mp.ticket || '');
                let val = 0;
                if (overridePrice > 0 && ui._estimatePositionPnlAtPrice) {
                    val = Number(ui._estimatePositionPnlAtPrice(mp, Number(overridePrice)) || 0);
                } else if (mRole === 'pos') {
                    val = _getLivePosPnl(ui, mp);
                } else {
                    const px = _getMemberTargetPrice(ui, mp, m.data, mRole);
                    if (px > 0 && ui._estimatePositionPnlAtPrice) val = Number(ui._estimatePositionPnlAtPrice(mp, px) || 0);
                }
                const prev = perTicket.get(tKey);
                if (!prev) {
                    perTicket.set(tKey, { mRole, val });
                } else if (mRole === 'pos' && prev.mRole !== 'pos') {
                    perTicket.set(tKey, { mRole, val });
                } else if (mRole === 'dyn' && prev.mRole === 'sl') {
                    perTicket.set(tKey, { mRole, val: Math.max(prev.val, val) });
                } else if (mRole === 'sl' && prev.mRole === 'dyn') {
                    perTicket.set(tKey, { mRole, val: Math.max(prev.val, val) });
                }
            }
            let sumMixed = 0;
            for (const entry of perTicket.values()) sumMixed += entry.val;
            return sumMixed;
        }
        let sum = 0;
        for (const m of bundle.members) {
            const mp = m && m.pos;
            if (!mp) continue;
            let px = Number(overridePrice || 0);
            if (!(px > 0)) {
                px = _getMemberTargetPrice(ui, mp, m.data, role);
            }
            if (px > 0 && ui._estimatePositionPnlAtPrice) sum += Number(ui._estimatePositionPnlAtPrice(mp, px) || 0);
        }
        return sum;
    }

    function queueClusterActionConfirm(ui, bundle, nextPrice = 0, lineObj = null, opts = {}) {
        if (!ui || !bundle) return;
        if (bundle.isHybridPoolCreateBundle && bundle.pending && ui._pendingTargetConfirm === bundle.pending) {
            const pend = bundle.pending;
            const sym = (pend.fallbackPos && pend.fallbackPos.symbol) || ui.currentSymbol;
            const dec = pend.decimals || (typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(sym) : 2);
            const roundedNext = nextPrice > 0
                ? (typeof ui._roundTargetPrice === 'function' ? ui._roundTargetPrice(nextPrice, sym) : Number(Number(nextPrice).toFixed(dec)))
                : 0;
            if (roundedNext === 0) {
                ui._dismissTargetConfirmBar({ revert: true });
                return;
            }
            pend.nextPrice = roundedNext;
            if (pend.data && !pend.data.destroyed) {
                if (pend.isTpEdit) {
                    pend.data.pendingTpCancel = false;
                    pend.data.pendingTpPrice = roundedNext;
                } else if (pend.slMode === 'dyn' || pend.actionType === 'modify_dyn_sl') {
                    pend.data.pendingDynSlCancel = false;
                    pend.data.pendingDynSlPrice = roundedNext;
                    if (!pend._hardSlUserEdited && typeof ui._resolveSafetyHardSlForDyn === 'function') {
                        const nextHard = ui._resolveSafetyHardSlForDyn(pend.fallbackPos, roundedNext, pend);
                        if (nextHard > 0) {
                            pend.dynHardSl = nextHard;
                            pend.data.pendingSlCancel = false;
                            pend.data.pendingSlPrice = nextHard;
                        }
                    }
                } else {
                    pend.data.pendingSlCancel = false;
                    pend.data.pendingSlPrice = roundedNext;
                }
            }
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
            return;
        }
        if (!Array.isArray(bundle.members) || bundle.members.length === 0) return;
        const role = String(bundle.role || 'pos');
        const leadMem = bundle.members.find(m => String(m.ticket) === String(bundle.leaderTicket)) || bundle.members[0];
        const d = leadMem && leadMem.data;
        const curSubj = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : (leadMem && leadMem.pos));
        if (!curSubj) return;

        if (ui._confirmAutoHideTimer) {
            clearTimeout(ui._confirmAutoHideTimer);
            ui._confirmAutoHideTimer = null;
        }
        const dec = ui._getSymbolDecimals(curSubj.symbol || ui.currentSymbol);
        const roundedNext = nextPrice > 0 ? ui._roundTargetPrice(nextPrice, curSubj.symbol) : 0;
        const key = `cluster:${bundle.key}:${roundedNext}`;
        const curPend = ui._pendingTargetConfirm;
        if (curPend && curPend.key === key && curPend.status === 'idle' && !(opts && opts.forceOpen)) {
            ui._dismissTargetConfirmBar({ revert: roundedNext > 0 });
            return;
        }
        const sameTargetClusterEdit = Boolean(
            curPend
            && curPend.status === 'idle'
            && curPend.clusterBundle
            && String(curPend.ticket) === String(curSubj.ticket)
            && (curPend.field === role || (role === 'dyn' && curPend.field === 'dyn_sl'))
            && (role === 'tp' || role === 'sl' || role === 'dyn')
            && roundedNext > 0
        );
        if (curPend && curPend.key !== key && curPend.status === 'idle') {
            ui._dismissTargetConfirmBar({ revert: !sameTargetClusterEdit });
        }
        stopDragPriceRange(ui);

        let actionType = 'close_position';
        let prevPrice = Number(curSubj.open_price || 0);
        if (role === 'pos' && bundle.isPending) {
            actionType = 'cancel_order';
        } else if (role === 'tp' || role === 'sl') {
            actionType = 'modify_target';
            prevPrice = (curPend && sameTargetClusterEdit && Number.isFinite(curPend.prevPrice))
                ? curPend.prevPrice
                : (ui._getEffectiveTargetPrice(curSubj, role) || 0);
        } else if (role === 'dyn') {
            actionType = 'modify_dyn_sl';
            const r = ui._getDynamicSlRuleForPos(curSubj);
            prevPrice = (curPend && sameTargetClusterEdit && Number.isFinite(curPend.prevPrice))
                ? curPend.prevPrice
                : (r ? Number(r.trigger_price || 0) : 0);
        }

        if (d && roundedNext > 0) {
            if (role === 'tp') {
                d.pendingTpCancel = false;
                d.pendingTpPrice = roundedNext;
            } else if (role === 'sl') {
                d.pendingSlCancel = false;
                d.pendingSlPrice = roundedNext;
            } else if (role === 'dyn') {
                d.pendingDynSlCancel = false;
                d.pendingDynSlPrice = roundedNext;
            }
        }

        const resolvedLine = (role === 'tp' && d && d.tpLine) ? d.tpLine
            : ((role === 'sl' && d && d.slLine) ? d.slLine
                : ((role === 'dyn' && d && d.dynSlLine) ? d.dynSlLine
                    : (lineObj || (role === 'pos' ? bundle.leaderAdapter : null) || null)));

        let dynExtras = {};
        if (role === 'dyn' && roundedNext > 0 && d) {
            const dynRule = typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(curSubj) : null;
            const defTf = typeof ui._getDefaultDynamicSlTimeframe === 'function' ? ui._getDefaultDynamicSlTimeframe(curSubj) : { timeframe: 'M15', source: 'chart' };
            const initDynStealth = typeof ui._resolveInitialPendingStealth === 'function' ? ui._resolveInitialPendingStealth(curSubj, 'sl') : false;
            const hardLocked = typeof ui._isCustomHardSlLocked === 'function' ? ui._isCustomHardSlLocked(curSubj) : false;
            const resolvedHard = typeof ui._resolveSafetyHardSlForDyn === 'function'
                ? ui._resolveSafetyHardSlForDyn(curSubj, roundedNext, { _hardSlUserEdited: hardLocked })
                : (typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(curSubj, 'sl') : 0);
            dynExtras = {
                slMode: 'dyn',
                dynStealth: initDynStealth,
                dynTf: (dynRule && dynRule.timeframe) ? dynRule.timeframe : defTf.timeframe,
                dynTfSource: defTf.source,
                dynExitMode: (dynRule && dynRule.exit_mode) ? dynRule.exit_mode : 'market',
                dynExitPreset: (dynRule && dynRule.exit_preset) ? dynRule.exit_preset : 'last_candle_close',
                dynExitPrice: (dynRule && dynRule.exit_price) ? Number(dynRule.exit_price) : 0,
                dynWickTrail: dynRule ? (dynRule.wick_trail !== false) : true,
                dynHardSl: resolvedHard,
                _hardSlUserEdited: hardLocked,
            };
        }

        ui._pendingTargetConfirm = {
            actionType,
            _openedAt: Date.now(),
            key,
            ticket: curSubj.ticket,
            data: d,
            ord: d && d.ord ? d.ord : null,
            fallbackPos: curSubj,
            lineObj: resolvedLine,
            clusterBundle: bundle,
            isTpEdit: role === 'tp',
            field: role === 'dyn' ? 'dyn_sl' : role,
            prevPrice,
            nextPrice: roundedNext,
            mode: (opts && opts.mode) ? opts.mode : 'confirm',
            status: 'idle',
            statusText: '',
            decimals: dec,
            ...dynExtras
        };
        _traceOrder('cluster', `cluster_confirm_open #${curSubj.ticket} ×${bundle.count} ${role}=${roundedNext}`, {
            ticket: curSubj.ticket,
            role,
            actionType,
            prevPrice,
            nextPrice: roundedNext,
            mode: ui._pendingTargetConfirm.mode,
            clusterCount: bundle.count,
            clusterKey: bundle.key,
            hasLineObj: Boolean(resolvedLine)
        });
        if (role === 'dyn' && roundedNext > 0 && typeof ui._syncDynSlConfirmChartLines === 'function') {
            ui._syncDynSlConfirmChartLines(ui._pendingTargetConfirm);
        }
        ui._renderTargetConfirmBar();
    }

    function triggerSeedClusterTarget(ui, bundle, field) {
        if (!ui || !bundle || !Array.isArray(bundle.members) || bundle.members.length === 0) return false;
        if (field !== 'tp' && field !== 'sl' && field !== 'dyn_sl') return false;
        const leadMem = bundle.members.find(m => String(m.ticket) === String(bundle.leaderTicket)) || bundle.members[0];
        const d = leadMem && leadMem.data;
        const subj = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : (leadMem && leadMem.pos));
        if (!subj || !d) return false;

        let sumPx = 0, cntPx = 0;
        for (const m of bundle.members) {
            const mp = (m && m.data && (m.data.pos || (m.data.ord && ui._asPositionLikeForOrd(m.data.ord)))) || (m && m.pos) || {};
            const px = Number(mp.open_price || mp.price || 0);
            if (px > 0) { sumPx += px; cntPx++; }
        }
        const entryAvg = cntPx > 0 ? (sumPx / cntPx) : Number(subj.open_price || subj.price || 0);
        const effTp = typeof ui._getEffectiveTargetPrice === 'function' ? Number(ui._getEffectiveTargetPrice(subj, 'tp') || 0) : Number(subj.tp || 0);
        const effSl = typeof ui._getEffectiveTargetPrice === 'function' ? Number(ui._getEffectiveTargetPrice(subj, 'sl') || 0) : Number(subj.sl || 0);
        const entryLine = d.posLine || d.line || bundle.leaderAdapter || null;

        let seededPx = 0;
        if (field === 'dyn_sl') {
            const curRule = typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(subj) : null;
            seededPx = Number((curRule && curRule.trigger_price) || 0) || effSl;
            if (!(seededPx > 0) && typeof ui._computeQuickSeedPendingTargetPrice === 'function') {
                seededPx = ui._computeQuickSeedPendingTargetPrice(subj, 'sl', entryAvg, effTp, entryLine);
            }
        } else {
            const curVal = field === 'tp' ? effTp : effSl;
            seededPx = curVal > 0
                ? curVal
                : (typeof ui._computeQuickSeedPendingTargetPrice === 'function'
                    ? ui._computeQuickSeedPendingTargetPrice(subj, field, entryAvg, field === 'tp' ? effSl : effTp, entryLine)
                    : 0);
        }
        if (!(seededPx > 0)) return false;

        hideDesktopClusterPicker(ui);
        hideMobileOrderHud(ui);
        hideCrosshairQuickRail(ui);
        ui._touchHoverPinned = false;
        ui._hoveredOrderTicket = null;
        if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();

        const roleKey = field === 'dyn_sl' ? 'dyn' : field;
        const scoped = {
            ...bundle,
            role: roleKey,
            key: `${bundle.key}:${roleKey}`,
            members: (bundle.members || []).map(m => (m ? { ...m, role: roleKey } : m))
        };
        if (field === 'tp') {
            d.pendingTpCancel = false;
            d.pendingTpPrice = seededPx;
        } else if (field === 'sl') {
            d.pendingSlCancel = false;
            d.pendingSlPrice = seededPx;
        } else {
            d.pendingDynSlCancel = false;
            d.pendingDynSlPrice = seededPx;
        }
        if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
        const tgtLine = field === 'tp' ? d.tpLine : (field === 'sl' ? d.slLine : d.dynSlLine);
        _traceOrder('cluster', `cluster_seed #${subj.ticket} ×${bundle.count} ${field} @ ${seededPx}`, {
            ticket: subj.ticket,
            field,
            seededPx,
            clusterCount: bundle.count,
            clusterKey: bundle.key,
            hasTargetLine: Boolean(tgtLine)
        });
        queueClusterActionConfirm(ui, scoped, seededPx, tgtLine || null, { mode: 'edit', forceOpen: true });
        return true;
    }

    async function executeClusterConfirm(ui, pending) {
        const bundle = pending && pending.clusterBundle;
        if (!ui || !bundle || !Array.isArray(bundle.members) || !window.TradingEngine) return;
        const actionStr = String(pending.actionType || '');
        const fieldStr = String(pending.field || '');
        const bundleRole = actionStr === 'modify_target'
            ? (fieldStr === 'sl' || String(bundle.role || '') === 'sl' ? 'sl' : 'tp')
            : (actionStr === 'modify_dyn_sl' || fieldStr === 'dyn_sl'
                ? 'dyn'
                : String(bundle.role || fieldStr || 'pos'));
        const isModifyTargetAction = actionStr === 'modify_target' || actionStr === 'modify_dyn_sl';
        const nextPrice = Number(pending.nextPrice || 0);
        pending.status = 'sending';
        pending.statusText = `Updating ×${bundle.count}…`;
        ui._renderTargetConfirmBar();

        try {
            const tasks = bundle.members.map(async (m) => {
                const md = m && m.data;
                const mp = (md && md.pos) ? md.pos : ((md && md.ord) ? ui._asPositionLikeForOrd(md.ord) : (m && m.pos));
                if (!mp) return null;
                const memRole = _getMemberRole(bundle, m);
                const role = isModifyTargetAction
                    ? bundleRole
                    : (memRole === 'pos' && (bundleRole === 'tp' || bundleRole === 'sl' || bundleRole === 'dyn') ? bundleRole : memRole);
                if (role === 'pos') {
                    if (actionStr && actionStr !== 'close_position' && actionStr !== 'cancel_order') return null;
                    if (bundle.isPending) {
                        const ordId = (md && md.ord && md.ord.ticket) || mp.ticket;
                        const accId = (md && md.ord && md.ord.account_id) || mp.account_id;
                        return typeof window.TradingEngine.cancelOrder === 'function'
                            ? window.TradingEngine.cancelOrder({ ticket: ordId, accountId: accId })
                            : (window.PaperTrading && window.PaperTrading.cancelOrder(ordId));
                    }
                    return window.TradingEngine.closePosition({ ticket: mp.ticket, accountId: mp.account_id });
                }
                if (role === 'tp' || role === 'sl') {
                    const rounded = nextPrice > 0 ? ui._roundTargetPrice(nextPrice, mp.symbol) : 0;
                    const patch = role === 'tp'
                        ? { tp: rounded, ...(pending.hideTp !== undefined ? { hideTp: Boolean(pending.hideTp) } : {}) }
                        : { sl: rounded, ...(pending.hideSl !== undefined ? { hideSl: Boolean(pending.hideSl) } : {}) };
                    if (md && md.isPendingOrderData && md.ord && typeof window.TradingEngine.modifyOrder === 'function') {
                        return window.TradingEngine.modifyOrder({ ticket: md.ord.ticket, accountId: md.ord.account_id, ...patch });
                    }
                    return window.TradingEngine.modifyPosition({ ticket: mp.ticket, accountId: mp.account_id, ...patch });
                }
                if (role === 'dyn') {
                    if (nextPrice <= 0 && typeof window.TradingEngine.deleteDynamicSlRule === 'function') {
                        return window.TradingEngine.deleteDynamicSlRule(mp.ticket, mp.account_id, mp.symbol);
                    }
                    const existing = ui._getDynamicSlRuleForPos(mp) || {};
                    const rounded = ui._roundTargetPrice(nextPrice, mp.symbol);
                    if (typeof window.TradingEngine.setDynamicSlRule === 'function') {
                        return window.TradingEngine.setDynamicSlRule({
                            ...existing,
                            ticket: mp.ticket,
                            account_id: mp.account_id,
                            symbol: mp.symbol,
                            trigger_price: rounded,
                            ...(pending.dynTf ? { timeframe: pending.dynTf } : {}),
                            ...(pending.dynExitMode ? { exit_mode: pending.dynExitMode } : {}),
                            ...(pending.dynExitPreset ? { exit_preset: pending.dynExitPreset } : {}),
                            ...(pending.dynExitPrice > 0 ? { exit_price: pending.dynExitPrice } : {}),
                            ...(pending.dynWickTrail !== undefined ? { wick_trail: Boolean(pending.dynWickTrail) } : {}),
                            ...(pending.dynStealth !== undefined ? { stealth: Boolean(pending.dynStealth) } : {})
                        });
                    }
                }
                return null;
            });
            const settled = await Promise.allSettled(tasks);
            let okCount = 0;
            const failMsgs = [];
            settled.forEach((r, idx) => {
                const mem = bundle.members[idx];
                const tStr = mem && mem.ticket ? `#${String(mem.ticket).slice(-4)}` : 'order';
                if (r.status === 'fulfilled') {
                    const v = r.value;
                    if (v && v.success === false) {
                        failMsgs.push(`${tStr}: ${v.error || v.message || 'rejected'}`);
                    } else {
                        okCount++;
                    }
                } else {
                    failMsgs.push(`${tStr}: ${(r.reason && r.reason.message) || r.reason || 'failed'}`);
                }
            });
            for (const m of bundle.members) {
                if (m && m.data) {
                    m.data.pendingTpPrice = null;
                    m.data.pendingSlPrice = null;
                    m.data.pendingDynSlPrice = null;
                    m.data.pendingTpCancel = false;
                    m.data.pendingSlCancel = false;
                    m.data.pendingDynSlCancel = false;
                }
            }
            if (pending.data) {
                pending.data.pendingTpPrice = null;
                pending.data.pendingSlPrice = null;
                pending.data.pendingDynSlPrice = null;
            }
            if (failMsgs.length > 0 && okCount === 0) {
                throw new Error(failMsgs[0]);
            }
            if (typeof ui.logActivity === 'function') ui.logActivity('Batch Cluster Update', `×${okCount}${failMsgs.length ? ` (${failMsgs.length} failed)` : ''} ${bundleRole.toUpperCase()}`);
            _traceOrder('cluster', `cluster_confirm_done ×${okCount}/${bundle.count} ${bundleRole}=${nextPrice}`, {
                clusterCount: bundle.count,
                okCount,
                failMsgs,
                role: bundleRole,
                nextPrice,
                tickets: bundle.members.map(m => m && m.ticket).filter(Boolean)
            });
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (window.MT5API && typeof window.MT5API.fetchFleetMirrorSnapshot === 'function') {
                setTimeout(() => window.MT5API.fetchFleetMirrorSnapshot().catch(() => {}), 250);
            }
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            if (ui._pendingTargetConfirm === pending) {
                if (failMsgs.length > 0) {
                    pending.status = 'error';
                    pending.statusText = `${okCount}/${bundle.count} ok · ${failMsgs[0]}`;
                    ui._renderTargetConfirmBar();
                } else {
                    pending.status = 'done';
                    pending.statusText = `Updated ×${okCount}`;
                    ui._renderTargetConfirmBar();
                    ui._confirmAutoHideTimer = setTimeout(() => {
                        if (ui._pendingTargetConfirm === pending) ui._dismissTargetConfirmBar({ revert: false });
                    }, 1800);
                }
            }
        } catch (err) {
            if (ui._pendingTargetConfirm === pending) {
                pending.status = 'error';
                pending.statusText = String((err && err.message) || err || 'Cluster update failed');
                ui._renderTargetConfirmBar();
            }
        }
    }

    function dismissClusterAndHover(ui, iframeDocOverride = null, opts = {}) {
        if (!ui) return;
        const docRef = iframeDocOverride || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
        if (typeof ui._clearOrderHoverDwell === 'function') ui._clearOrderHoverDwell();
        if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
        ui._isPointerInClusterPicker = false;
        ui._isPointerInHybridMergePopover = false;
        ui._activeClusterSelection = null;
        ui._reopenClusterAfterEdit = null;
        ui._hoveredClusterKey = null;
        ui._hoveredClusterAnchorRect = null;
        ui._clusterPickerLockPos = null;
        const hmElDismiss = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
        const keepExplicitPop = Boolean(hmElDismiss && hmElDismiss.style.display !== 'none' && (hmElDismiss._tvExplicitOpen || hmElDismiss._tvPoolAddMode));
        if (!keepExplicitPop || (opts && opts.force)) {
            window.TVDraftOrderModes?.hideHybridMergePopover?.(ui);
        }
        ui._latchedHoverZone = null;
        ui._latchedGraceUntil = 0;
        ui._hoveredOrderOrigRect = null;
        ui._hoveredLineTarget = null;
        ui._hoveredStealthTarget = null;
        ui._mobileClusterKey = null;
        ui._touchHoverPinned = false;
        ui._touchPinnedKind = null;
        ui._touchPinnedTicket = null;
        hideDesktopClusterPicker(ui);
        hideMobileOrderHud(ui);
        hideCrosshairQuickRail(ui);
        if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
        if (typeof ui._applyChartHoverState === 'function') {
            ui._applyChartHoverState(null, null, docRef, null);
        } else {
            sync(ui, null, null);
        }
        layoutOverlappingChartLines(ui);
        refreshOrderGroupHighlight(ui, docRef);
    }

    function _getClusterViewportAnchorRect(ui, pk) {
        try {
            const ar = ui && ui._hoveredClusterAnchorRect;
            if (ar && ar.fixedViewportRect && Number.isFinite(ar.fixedViewportRect.left)) {
                return ar.fixedViewportRect;
            }
            if (pk && pk._tvAnchorRect && Number.isFinite(pk._tvAnchorRect.left)) {
                return pk._tvAnchorRect;
            }
            if (pk && pk._tvLastCurPill && Number.isFinite(pk._tvLastCurPill.left)) {
                return pk._tvLastCurPill;
            }
            if (ar && Number.isFinite(ar.left) && ar.left > -9000) {
                const docRef = (pk && pk._tvDocRef) || (ui && typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
                const cv0 = docRef && (typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(docRef) : docRef.querySelector('canvas'));
                const cvR = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
                const ifEl = (ui && ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (docRef && docRef.defaultView && docRef.defaultView.frameElement) || document.querySelector('iframe[id^="tradingview_"]');
                const ifR = ifEl && ifEl.getBoundingClientRect ? ifEl.getBoundingClientRect() : { left: 0, top: 0 };
                if (cvR) {
                    const ox = ifR.left + cvR.left;
                    const oy = ifR.top + cvR.top;
                    return { left: ox + ar.left, right: ox + ar.right, top: oy + ar.top, bottom: oy + ar.bottom };
                }
            }
        } catch (_) {}
        return null;
    }

    function _getReplayBarRect() {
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

    function isPointInHybridHoverZone(ui, vpX, vpY) {
        try {
            if (!ui || !Number.isFinite(vpX) || !Number.isFinite(vpY)) return false;
            const hm = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
            if (!hm || hm.style.display === 'none') return false;
            const hr = hm.getBoundingClientRect ? hm.getBoundingClientRect() : null;
            if (!hr || !(hr.width > 0 && hr.height > 0)) return false;
            if (vpX >= hr.left - 14 && vpX <= hr.right + 14 && vpY >= hr.top - 14 && vpY <= hr.bottom + 14) return true;
            const pk = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            if (pk && pk.style.display !== 'none' && (hm._tvKeepClusterPicker || hm._tvFromClusterKey)) {
                const pr = pk.getBoundingClientRect ? pk.getBoundingClientRect() : null;
                if (pr && pr.width > 0 && pr.height > 0) {
                    if (vpX >= pr.left - 12 && vpX <= pr.right + 12 && vpY >= pr.top - 12 && vpY <= pr.bottom + 12) return true;
                    const hGapPk = Math.max(0, Math.max(hr.left - pr.right, pr.left - hr.right));
                    const vGapPk = Math.max(0, Math.max(hr.top - pr.bottom, pr.top - hr.bottom));
                    if (hGapPk <= 48 && vGapPk <= 18) {
                        const bx1 = Math.min(pr.right, hr.right) - 10;
                        const bx2 = Math.max(pr.left, hr.left) + 10;
                        const by1 = Math.max(Math.min(pr.top, hr.top), Math.min(pr.bottom, hr.bottom) - Math.max(hr.height, 40)) - 14;
                        const by2 = Math.max(pr.bottom, hr.bottom) + 14;
                        if (vpX >= Math.min(bx1, hr.left - 12) && vpX <= Math.max(bx2, hr.right + 12) && vpY >= Math.min(hr.top, pr.top) - 12 && vpY <= by2) {
                            return true;
                        }
                    }
                    if (vGapPk <= 48 && hGapPk <= 18) {
                        const x1 = Math.min(pr.left, hr.left) - 14;
                        const x2 = Math.max(pr.right, hr.right) + 14;
                        const y1 = Math.min(pr.top, hr.top) - 14;
                        const y2 = Math.max(pr.bottom, hr.bottom) + 14;
                        if (vpX >= x1 && vpX <= x2 && vpY >= y1 && vpY <= y2) return true;
                    }
                }
            }
            let ancR = (hm._tvLastAnchorRect && Number.isFinite(hm._tvLastAnchorRect.left)) ? hm._tvLastAnchorRect : null;
            if (!ancR && ui._hoveredLineAdapter && typeof ui._getLineCanvasHitMetrics === 'function') {
                const am = ui._getLineCanvasHitMetrics(ui._hoveredLineAdapter);
                const ac = am && am.cache;
                if (ac && ac.right > ac.left) {
                    const docA = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
                    const cvA = docA && (typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(docA) : docA.querySelector('canvas'));
                    const cvRA = cvA && cvA.getBoundingClientRect ? cvA.getBoundingClientRect() : null;
                    const ifElA = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (docA && docA.defaultView && docA.defaultView.frameElement);
                    const ifRA = ifElA && ifElA.getBoundingClientRect ? ifElA.getBoundingClientRect() : { left: 0, top: 0 };
                    if (cvRA) {
                        ancR = {
                            left: ifRA.left + cvRA.left + ac.left,
                            right: ifRA.left + cvRA.left + ac.right,
                            top: ifRA.top + cvRA.top + ac.top,
                            bottom: ifRA.top + cvRA.top + (Number.isFinite(ac.bottom) ? ac.bottom : (ac.top + 22))
                        };
                    }
                }
            }
            if (ancR && Number.isFinite(ancR.left)) {
                if (vpX >= ancR.left - 14 && vpX <= ancR.right + 14 && vpY >= ancR.top - 14 && vpY <= ancR.bottom + 14) return true;
                const fx1 = Math.min(ancR.left, hr.left) - 14;
                const fx2 = Math.max(ancR.right, hr.right) + 14;
                const fy1 = Math.min(ancR.top, hr.top) - 14;
                const fy2 = Math.max(ancR.bottom, hr.bottom) + 14;
                if (vpX >= fx1 && vpX <= fx2 && vpY >= fy1 && vpY <= fy2) {
                    const hGap = Math.max(0, Math.max(hr.left - ancR.right, ancR.left - hr.right));
                    const vGap = Math.max(0, Math.max(hr.top - ancR.bottom, ancR.top - hr.bottom));
                    if (hGap <= 48 && vGap <= 48) return true;
                }
            }
        } catch (_) {}
        return false;
    }

    function isPointInClusterHoverZone(ui, vpX, vpY) {
        try {
            if (!ui || !Number.isFinite(vpX) || !Number.isFinite(vpY)) return false;
            const pk = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            const pkVisible = Boolean(pk && pk.style.display !== 'none');
            if (!pkVisible && ui._hoveredClusterKey == null) return false;

            if (pkVisible) {
                const pr = pk.getBoundingClientRect();
                if (pr && pr.width > 0 && pr.height > 0) {
                    if (vpX >= pr.left - 12 && vpX <= pr.right + 12 && vpY >= pr.top - 12 && vpY <= pr.bottom + 12) {
                        return true;
                    }
                    const anc = _getClusterViewportAnchorRect(ui, pk);
                    if (anc && Number.isFinite(anc.left) && Number.isFinite(anc.right)) {
                        const ax1 = anc.left - 14;
                        const ax2 = anc.right + 14;
                        const ay1 = anc.top - 14;
                        const ay2 = anc.bottom + 14;
                        if (vpX >= ax1 && vpX <= ax2 && vpY >= ay1 && vpY <= ay2) return true;
                        const px1 = pr.left - 12;
                        const px2 = pr.right + 12;
                        const py1 = pr.top - 12;
                        const py2 = pr.bottom + 12;
                        // Seamless funnel bridge between anchor and picker (covers gap without stray horizontal tail)
                        const bx1 = Math.min(ax1, px1) - 6;
                        const bx2 = Math.max(ax2, px2) + 6;
                        if (vpX >= bx1 && vpX <= bx2) {
                            if (py1 >= ay1 && vpY >= ay1 && vpY <= py1 + 14) return true;
                            if (py2 <= ay2 && vpY >= py2 - 14 && vpY <= ay2) return true;
                            if (vpY >= Math.min(ay1, py1) && vpY <= Math.max(ay2, py2)
                                && vpX >= Math.min(ax2, px2) - 14 && vpX <= Math.max(ax1, px1) + 14) {
                                return true;
                            }
                        }
                    }
                }
            } else {
                const anc = _getClusterViewportAnchorRect(ui, null);
                if (anc && vpX >= anc.left - 14 && vpX <= anc.right + 14 && vpY >= anc.top - 14 && vpY <= anc.bottom + 14) {
                    return true;
                }
            }

            const popMenu = typeof document !== 'undefined' ? document.getElementById('tv-cp-close-menu') : null;
            if (popMenu && popMenu.style.display !== 'none') {
                const mr = popMenu.getBoundingClientRect();
                if (mr && mr.width > 0 && vpX >= mr.left - 8 && vpX <= mr.right + 8 && vpY >= mr.top - 8 && vpY <= mr.bottom + 8) {
                    return true;
                }
            }

            const hmPop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
            if (hmPop && hmPop.style.display !== 'none') {
                const hr = hmPop.getBoundingClientRect ? hmPop.getBoundingClientRect() : null;
                if (hr && hr.width > 0) {
                    if (vpX >= hr.left - 12 && vpX <= hr.right + 12 && vpY >= hr.top - 12 && vpY <= hr.bottom + 12) return true;
                    if (pkVisible) {
                        const pr2 = pk.getBoundingClientRect();
                        if (pr2 && pr2.width > 0) {
                            const bx1 = Math.min(pr2.left, hr.left) - 10;
                            const bx2 = Math.max(pr2.right, hr.right) + 10;
                            const by1 = Math.min(pr2.top, hr.top) - 10;
                            const by2 = Math.max(pr2.bottom, hr.bottom) + 10;
                            if (vpX >= bx1 && vpX <= bx2 && vpY >= by1 && vpY <= by2) {
                                const hGap = Math.max(0, Math.max(hr.left - pr2.right, pr2.left - hr.right));
                                const vGap = Math.max(0, Math.max(hr.top - pr2.bottom, pr2.top - hr.bottom));
                                if (hGap <= 28 && vGap <= 28) return true;
                            }
                        }
                    }
                }
            }

            if (pkVisible && ui._activeClusterSelection && ui._hoveredLineAdapter && typeof ui._getLineCanvasHitMetrics === 'function') {
                const hmIso = ui._getLineCanvasHitMetrics(ui._hoveredLineAdapter);
                const cIso = hmIso && hmIso.cache;
                if (cIso && cIso.right > cIso.left) {
                    const docIso = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
                    const cvIso = (docIso && typeof ui._getMainChartPaneCanvas === 'function') ? ui._getMainChartPaneCanvas(docIso) : (docIso ? docIso.querySelector('canvas') : null);
                    const cvRIso = cvIso && cvIso.getBoundingClientRect ? cvIso.getBoundingClientRect() : null;
                    const ifElIso = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (docIso && docIso.defaultView && docIso.defaultView.frameElement);
                    const ifRIso = ifElIso && ifElIso.getBoundingClientRect ? ifElIso.getBoundingClientRect() : { left: 0, top: 0 };
                    if (cvRIso) {
                        const oxI = ifRIso.left + cvRIso.left;
                        const oyI = ifRIso.top + cvRIso.top;
                        const il = oxI + cIso.left - 12;
                        const ir = oxI + cIso.right + 12;
                        const it = oyI + cIso.top - 12;
                        const ib = oyI + (Number.isFinite(cIso.bottom) ? cIso.bottom : (cIso.top + 22)) + 12;
                        if (vpX >= il && vpX <= ir && vpY >= it && vpY <= ib) return true;
                        const prIso = pk.getBoundingClientRect();
                        if (prIso && prIso.width > 0) {
                            const fLeft = Math.min(prIso.left, il) - 8;
                            const fRight = Math.max(prIso.right, ir) + 8;
                            const fTop = Math.min(prIso.bottom, ib);
                            const fBot = Math.max(prIso.top, it);
                            if (vpX >= fLeft && vpX <= fRight && vpY >= fTop - 16 && vpY <= fBot + 16) return true;
                        }
                    }
                }
            }
        } catch (_) {}
        return false;
    }

    function ensureParentCorridorBridge(ui) {
        if (!ui || ui._tvParentBridgeBound || typeof document === 'undefined') return;
        ui._tvParentBridgeBound = true;
        document.addEventListener('mousemove', (ev) => {
            if (!ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
            ui._lastParentMouse = { clientX: ev.clientX, clientY: ev.clientY, at: Date.now() };
            const tgt = ev.target;
            const overRail = Boolean(tgt && tgt.closest && tgt.closest('#tv-crosshair-quick-rail'));
            if (overRail) {
                ui._isPointerInCrosshairRail = true;
                if (!ev._tvRailHandled) {
                    ev._tvRailHandled = true;
                    syncCrosshairQuickRail(ui, ev, null, null, { fromParentDoc: true });
                }
                return;
            } else if (ui._isPointerInCrosshairRail) {
                ui._isPointerInCrosshairRail = false;
                if (!(tgt && tgt.tagName === 'IFRAME')) hideCrosshairQuickRail(ui);
            }
            const overFloat = Boolean(tgt && tgt.closest && tgt.closest('#tv-cluster-picker, #tv-hybrid-merge-popover, #tv-universal-orders-pill, #tv-cp-close-menu, #tv-target-confirm-bar, #tv-target-confirm-actions'));
            if (overFloat && tgt && tgt.closest && tgt.closest('#tv-cluster-picker')) {
                ui._isPointerInClusterPicker = true;
            } else if (!overFloat && ui._isPointerInClusterPicker) {
                ui._isPointerInClusterPicker = false;
            }
            if (overFloat && tgt && tgt.closest && tgt.closest('#tv-hybrid-merge-popover')) {
                ui._isPointerInHybridMergePopover = true;
            } else if (!overFloat && ui._isPointerInHybridMergePopover) {
                ui._isPointerInHybridMergePopover = false;
            }
            if (ui._hoveredOrderTicket == null && ui._hoveredClusterKey == null && !ui._activeClusterSelection && !ui._activeHybridMergeMtId) return;
            if (overFloat || isPointInClusterHoverZone(ui, ev.clientX, ev.clientY) || isPointInHybridHoverZone(ui, ev.clientX, ev.clientY)) {
                if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                return;
            }
            const corrT = ui._hoveredOrderTicket ?? (ui._activeClusterSelection && ui._activeClusterSelection.selectedTicket);
            if (corrT == null) return;
            const docRef = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
            const cv0 = docRef && (typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(docRef) : docRef.querySelector('canvas'));
            const cvRect = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
            const ifEl = ui.widget && ui.widget._iFrame;
            const ifRect = ifEl && ifEl.getBoundingClientRect ? ifEl.getBoundingClientRect() : { left: 0, top: 0 };
            if (!cvRect) return;
            const lx = ev.clientX - (ifRect.left + cvRect.left);
            const ly = ev.clientY - (ifRect.top + cvRect.top);
            if (isInOrderCorridor(ui, corrT, lx, ly)) {
                if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
            }
        }, true);
        document.addEventListener('keydown', (ev) => {
            if (!ev || ev.key !== 'Escape') return;
            const picker = document.getElementById('tv-cluster-picker');
            const hasPicker = Boolean(picker && picker.style.display !== 'none');
            const hasMobHud = Boolean(document.getElementById('tv-mobile-order-hud') && document.getElementById('tv-mobile-order-hud').style.display !== 'none');
            if (!hasPicker && !hasMobHud && ui._hoveredOrderTicket == null && ui._hoveredClusterKey == null && !ui._activeClusterSelection && !ui._touchHoverPinned) return;
            if (ui._pendingTargetConfirm) return;
            dismissClusterAndHover(ui);
        }, true);
        document.addEventListener('mousedown', (ev) => {
            const tgt = ev && ev.target;
            if (tgt && tgt.closest && tgt.closest('#tv-cluster-picker, #tv-hybrid-merge-popover, #tv-universal-orders-pill, #tv-cp-close-menu, #tv-mobile-order-hud, #tv-target-confirm-bar, #tv-target-confirm-actions, #tv-crosshair-quick-rail, iframe')) return;
            if (ui._pendingTargetConfirm) return;
            const picker = document.getElementById('tv-cluster-picker');
            const hasPicker = Boolean(picker && picker.style.display !== 'none');
            if (hasPicker || ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || ui._activeClusterSelection) {
                dismissClusterAndHover(ui);
            }
        }, true);
    }

    function shouldKeepHoverAlive(ui) {
        if (!ui) return false;
        const pk = document.getElementById('tv-cluster-picker');
        const pkVisible = Boolean(pk && pk.style.display !== 'none');
        if (ui._isPointerInClusterPicker && pkVisible) return true;
        const hm = document.getElementById('tv-hybrid-merge-popover');
        const hmVisible = Boolean(hm && hm.style.display !== 'none');
        if (ui._isPointerInHybridMergePopover && hmVisible) return true;
        try {
            if (document.querySelector('#tv-cluster-picker:hover, #tv-hybrid-merge-popover:hover, #tv-universal-orders-pill:hover, #tv-cp-close-menu:hover, #tv-target-confirm-bar:hover, #tv-target-confirm-actions:hover, #tv-line-hover-projection:hover')) {
                return true;
            }
            const corrT = ui._hoveredOrderTicket ?? (ui._activeClusterSelection && ui._activeClusterSelection.selectedTicket);
            if (pkVisible || hmVisible) {
                if (ui.isMouseOverChart && Number.isFinite(ui._lastChartLocalX) && Number.isFinite(ui._lastChartLocalY)) {
                    const docRef = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
                    const cv0 = docRef && (typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(docRef) : docRef.querySelector('canvas'));
                    const cvR = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
                    const ifEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (docRef && docRef.defaultView && docRef.defaultView.frameElement);
                    const ifR = ifEl ? ifEl.getBoundingClientRect() : { left: 0, top: 0 };
                    const cx = ifR.left + (cvR ? cvR.left : 0) + ui._lastChartLocalX;
                    const cy = ifR.top + (cvR ? cvR.top : 0) + ui._lastChartLocalY;
                    if (isPointInClusterHoverZone(ui, cx, cy) || isPointInHybridHoverZone(ui, cx, cy)) return true;
                }
                const pm = ui._lastParentMouse;
                if (pm && (Date.now() - pm.at) < 420 && (isPointInClusterHoverZone(ui, pm.clientX, pm.clientY) || isPointInHybridHoverZone(ui, pm.clientX, pm.clientY))) return true;
            }
            if (ui.isMouseOverChart && corrT != null && Number.isFinite(ui._lastChartLocalX) && Number.isFinite(ui._lastChartLocalY)) {
                if (isInOrderCorridor(ui, corrT, ui._lastChartLocalX, ui._lastChartLocalY)) return true;
            }
        } catch (_) {}
        return false;
    }

    function prepareClusterForConfirm(ui, pending) {
        if (!ui || !pending) return;
        if ((ui._hoveredClusterKey || (ui._activeClusterSelection && ui._activeClusterSelection.bundle)) && !pending.clusterBundle) {
            const curB = (ui._activeClusterSelection && ui._activeClusterSelection.bundle) || null;
            ui._reopenClusterAfterEdit = {
                key: String(ui._hoveredClusterKey || (curB && curB.key) || ''),
                role: String((curB && curB.role) || pending.field || 'pos'),
                ticket: String(pending.ticket || ''),
            };
        }
        ui._activeClusterSelection = null;
        hideDesktopClusterPicker(ui);
    }

    function hideDesktopClusterPicker(ui) {
        if (ui && (ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated))) {
            const p = ui._pendingTargetConfirm;
            if (!ui._reopenClusterAfterEdit && !(p && p.clusterBundle)) {
                const actB = (ui._activeClusterSelection && ui._activeClusterSelection.bundle)
                    || (ui._hoveredClusterKey && ui._tvAllEntryClustersByKey ? ui._tvAllEntryClustersByKey.get(String(ui._hoveredClusterKey)) : null);
                const actT = (p && p.ticket != null ? p.ticket : null)
                    ?? (ui._activeClusterSelection && ui._activeClusterSelection.selectedTicket)
                    ?? ui._hoveredOrderTicket
                    ?? ui._draggingTargetTicket
                    ?? (ui._posDragSession && ui._posDragSession.pos && ui._posDragSession.pos.ticket);
                if (actB && actT != null) {
                    ui._reopenClusterAfterEdit = {
                        key: String(actB.key || ui._hoveredClusterKey || ''),
                        role: String(actB.role || 'pos'),
                        ticket: String(actT),
                    };
                }
            }
        }
        const picker = document.getElementById('tv-cluster-picker');
        if (picker && picker.style.display !== 'none') {
            _traceOrder('cluster', `cluster_picker_hide (${ui && ui._hoveredClusterKey ? ui._hoveredClusterKey : 'closed'})`, {
                key: (ui && ui._hoveredClusterKey) || null
            });
        }
        if (picker) {
            picker.style.display = 'none';
            picker._tvLaunchRect = null;
            picker._tvAnchorRect = null;
            picker._tvLastCurPill = null;
            picker._tvActiveRowT = null;
        }
        if (ui) {
            const docHide = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
            if (docHide) _syncSafeZoneDockOverlap(docHide, null, null);
            ui._hoveredClusterKey = null;
            ui._isPointerInClusterPicker = false;
            ui._clusterPickerLockPos = null;
            if (ui._clusterHoverDwellTimer) {
                clearTimeout(ui._clusterHoverDwellTimer);
                ui._clusterHoverDwellTimer = null;
            }
            if (ui._clusterHoverExitTimer) {
                clearTimeout(ui._clusterHoverExitTimer);
                ui._clusterHoverExitTimer = null;
            }
            if (ui._poolRowHoverDwellTimer) {
                clearTimeout(ui._poolRowHoverDwellTimer);
                ui._poolRowHoverDwellTimer = null;
            }
        }
    }

    function _getClusterRowProtTagsHtml(ui, bundle, mem, dec, isDark) {
        const d = mem && mem.data;
        const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : (mem && mem.pos)) || {};
        const role = _getMemberRole(bundle, mem);
        const checkHidden = (field) => {
            if (ui && typeof ui._getTargetStealthMode === 'function') {
                const m = ui._getTargetStealthMode(p, field);
                if (m && m !== 'mt5') return true;
            }
            const sr = ui && typeof ui._getStealthRuleForPos === 'function' ? ui._getStealthRuleForPos(p) : null;
            return Boolean(sr && (field === 'tp' ? sr.hide_tp : sr.hide_sl));
        };
        const rawTp = Number((d && d.pendingTpPrice != null ? d.pendingTpPrice : (ui && ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(p, 'tp') : p.tp)) || 0);
        const rawSl = Number((d && d.pendingSlPrice != null ? d.pendingSlPrice : (ui && ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(p, 'sl') : p.sl)) || 0);
        const symMts = (p && p.ticket != null && window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
            ? (window.TradingEngine.getMergedTargets(p.symbol || ui?.currentSymbol) || [])
            : [];
        const mtTpObj = symMts.find(mt => mt && mt.role !== 'sl' && Array.isArray(mt.tickets) && mt.tickets.some(t => String(t) === String(p.ticket))) || null;
        const mtSlObj = symMts.find(mt => mt && mt.role === 'sl' && Array.isArray(mt.tickets) && mt.tickets.some(t => String(t) === String(p.ticket))) || null;
        const effTp = rawTp > 0 ? rawTp : Number(mtTpObj?.price || 0);
        const effSl = rawSl > 0 ? rawSl : Number(mtSlObj?.price || 0);
        const isMergedTp = rawTp <= 0 && Boolean(mtTpObj && effTp > 0);
        const isMergedSl = rawSl <= 0 && Boolean(mtSlObj && effSl > 0);
        const dynRule = ui && typeof ui._getDynamicSlRuleForPos === 'function' ? ui._getDynamicSlRuleForPos(p) : null;
        const effDyn = Number((d && d.pendingDynSlPrice != null ? d.pendingDynSlPrice : (dynRule && dynRule.trigger_price)) || 0);
        const hasDyn = Boolean(effDyn > 0 || (dynRule && dynRule.enabled !== false));
        const tpHid = effTp > 0 && checkHidden('tp');
        const slHid = effSl > 0 && checkHidden('sl');
        const dynHid = hasDyn && Boolean((dynRule && dynRule.stealth) || checkHidden('sl'));
        const stealthMark = '<span title="Stealth" style="font-size:9px;line-height:1;">&#129399;</span>';
        const chipBase = 'display:inline-flex;align-items:center;gap:2px;height:15px;padding:0 4px;border-radius:3px;font-size:9.5px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1;white-space:nowrap;';

        if (role === 'tp' || role === 'sl' || role === 'dyn') {
            const tags = [];
            if (role === 'tp' && tpHid) tags.push(stealthMark);
            if (role === 'sl' && slHid) tags.push(stealthMark);
            if (role === 'dyn' && dynHid) tags.push(stealthMark);
            if (role === 'sl' && hasDyn && !(bundle && bundle.hasMixedRoles)) {
                tags.push(`<span style="${chipBase}background:${isDark ? 'rgba(139,92,246,0.20)' : 'rgba(139,92,246,0.12)'};color:#8b5cf6;">&#9889;${effDyn > 0 ? effDyn.toFixed(dec) : ''}${dynHid ? stealthMark : ''}</span>`);
            }
            return tags.join('');
        }
        const chips = [];
        if (effTp > 0) {
            const tpPre = isMergedTp ? '<span style="font-size:8.5px;opacity:0.85;">Pool </span>' : '';
            const tpTit = isMergedTp ? ` title="Exit Pool TP across ${mtTpObj.tickets.length} orders"` : '';
            chips.push(`<span${tpTit} style="${chipBase}background:${isDark ? 'rgba(8,153,129,0.18)' : 'rgba(8,153,129,0.11)'};color:#089981;${isMergedTp ? 'border:1px solid rgba(124,58,237,0.42);' : ''}">${tpPre}${effTp.toFixed(dec)}${tpHid ? stealthMark : ''}</span>`);
        }
        if (effSl > 0) {
            const slPre = isMergedSl ? '<span style="font-size:8.5px;opacity:0.85;">Pool </span>' : '';
            const slTit = isMergedSl ? ` title="Exit Pool SL across ${mtSlObj.tickets.length} orders"` : '';
            chips.push(`<span${slTit} style="${chipBase}background:${isDark ? 'rgba(249,115,22,0.18)' : 'rgba(249,115,22,0.11)'};color:#f97316;${isMergedSl ? 'border:1px solid rgba(124,58,237,0.42);' : ''}">${slPre}${effSl.toFixed(dec)}${slHid ? stealthMark : ''}</span>`);
        }
        if (hasDyn) {
            chips.push(`<span style="${chipBase}background:${isDark ? 'rgba(139,92,246,0.20)' : 'rgba(139,92,246,0.12)'};color:#8b5cf6;">&#9889;${effDyn > 0 ? effDyn.toFixed(dec) : ''}${dynHid ? stealthMark : ''}</span>`);
        }
        return chips.join('');
    }

    function _collectVisibleOrderAvoidRects(ui, docRef, originLeft, originTop, bundle, fallbackPillRect) {
        const rects = [];
        const rbRect = _getReplayBarRect();
        if (rbRect) rects.push(rbRect);
        const seenAd = new Set();
        const seenCoord = new Set();
        if (fallbackPillRect) rects.push(fallbackPillRect);
        const pushCacheRect = (ad) => {
            if (!ad || seenAd.has(ad)) return;
            seenAd.add(ad);
            if (ad._tvClusterHiddenPeer || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) return;
            const hm = typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(ad) : null;
            const c = hm && hm.cache;
            if (!c || !Number.isFinite(c.left) || !Number.isFinite(c.right) || c.right <= c.left) return;
            const l = Number.isFinite(c._tvTargetLeft) ? Math.min(c.left, c._tvTargetLeft) : c.left;
            const r = Number.isFinite(c._tvTargetRight) ? Math.max(c.right, c._tvTargetRight) : c.right;
            const t = Number.isFinite(c._tvTargetTop) ? Math.min(c.top, c._tvTargetTop) : c.top;
            const b = Number.isFinite(c._tvTargetBottom) ? Math.max(c.bottom, c._tvTargetBottom) : c.bottom;
            const cKey = `${Math.round(l)}:${Math.round(r)}:${Math.round(t)}:${Math.round(b)}`;
            if (seenCoord.has(cKey)) return;
            seenCoord.add(cKey);
            rects.push({
                left: originLeft + l,
                right: originLeft + r,
                top: originTop + t,
                bottom: originTop + b,
            });
        };
        if (bundle && bundle.leaderAdapter) pushCacheRect(bundle.leaderAdapter);
        if (ui && typeof ui._getAllChartGroupEntries === 'function') {
            for (const [, d] of ui._getAllChartGroupEntries()) {
                if (!d || d.destroyed) continue;
                pushCacheRect(d.posLine);
                pushCacheRect(d.line);
                pushCacheRect(d.tpLine);
                pushCacheRect(d.slLine);
                pushCacheRect(d.dynSlLine);
            }
        }
        return rects;
    }

    function _computeClusterPickerPosition(picker, bundle, pillRect, avoidRects = null) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const rbRect = _getReplayBarRect();
        const effMaxBot = (l, w) => {
            const base = vh - 12;
            if (!rbRect) return base;
            const hOver = (l + w > rbRect.left - 8) && (l < rbRect.right + 8);
            return hOver ? Math.min(base, Math.max(80, Math.round(rbRect.top - 8))) : base;
        };
        const pillLeft = pillRect.left;
        const pillRight = pillRect.right;
        const pillTop = pillRect.top;
        const pillBottom = pillRect.bottom;
        const obstacles = (Array.isArray(avoidRects) && avoidRects.length > 0) ? avoidRects : [pillRect];
        const overlapsRect = (r, l, t, w, h, padX = 6, padY = 4) => !(l + w <= r.left - padX || l >= r.right + padX || t + h <= r.top - padY || t >= r.bottom + padY);
        const overlapsAny = (l, t, w, h) => obstacles.some(r => overlapsRect(r, l, t, w, h));
        const clampLeft = (prefL, w) => Math.max(8, Math.min(vw - w - 8, prefL));
        const clampTop = (prefT, h, l = 8, w = 260) => Math.max(8, Math.min(effMaxBot(l, w) - h, prefT));

        picker.style.maxWidth = `${Math.min(540, Math.max(220, vw - 16))}px`;
        let r = picker.getBoundingClientRect();
        let pw = (r && r.width > 0) ? Math.round(r.width) : (picker.offsetWidth || 260);
        let ph = (r && r.height > 0) ? Math.round(r.height) : (picker.offsetHeight || 140);

        if (bundle && bundle.isUniversal) {
            const lUniv = Math.max(8, Math.min(vw - pw - 8, pillRight - pw));
            const maxBotU = effMaxBot(lUniv, pw);
            const tUniv = (pillBottom + 6 + ph <= maxBotU) ? Math.round(pillBottom + 6) : Math.max(8, Math.round(maxBotU - ph));
            return { left: lUniv, top: tUniv };
        }

        const midY = (pillTop + pillBottom) / 2;
        const rowObs = obstacles.filter(o =>
            o.bottom >= pillTop - 10
            && o.top <= pillBottom + 10
            && o.right >= pillLeft - 8
            && o.left <= pillRight + 8
        );
        const rowBot = Math.max(pillBottom, midY + 12, rowObs.length ? Math.max(...rowObs.map(o => o.bottom)) : pillBottom);
        const rowTop = Math.min(pillTop, midY - 12, rowObs.length ? Math.min(...rowObs.map(o => o.top)) : pillTop);

        // Anchor directly above or below the hovered block where empty space is available (preferring zero overlap with other order pills & replay toolbar).
        const preferLeftAnchor = Boolean(bundle && bundle.isLeftSide);
        const anchorLeft = clampLeft(preferLeftAnchor ? pillLeft : (pillRight - pw), pw);
        const maxBotHere = effMaxBot(anchorLeft, pw);
        const belowTop = Math.round(rowBot + 6);
        const aboveTop = Math.round(rowTop - ph - 6);
        const rowObsSet = new Set(rowObs);
        const otherObs = obstacles.filter(o => !rowObsSet.has(o));
        const otherOverlapArea = (l, t, w, h) => {
            let area = 0;
            for (const o of otherObs) {
                const ix = Math.max(0, Math.min(l + w + 4, o.right + 4) - Math.max(l - 4, o.left - 4));
                const iy = Math.max(0, Math.min(t + h + 2, o.bottom + 2) - Math.max(t - 2, o.top - 2));
                area += ix * iy;
            }
            return area;
        };
        const belowFits = (belowTop + ph <= maxBotHere);
        const aboveFits = (aboveTop >= 8);
        if (belowFits && aboveFits) {
            const belowArea = otherOverlapArea(anchorLeft, belowTop, pw, ph);
            const aboveArea = otherOverlapArea(anchorLeft, aboveTop, pw, ph);
            return { left: anchorLeft, top: aboveArea < belowArea ? aboveTop : belowTop };
        }
        if (belowFits) return { left: anchorLeft, top: belowTop };
        if (aboveFits) return { left: anchorLeft, top: aboveTop };
        const spaceBelow = Math.max(0, maxBotHere - rowBot);
        const spaceAbove = Math.max(0, rowTop - 8);
        const fallbackTop = spaceBelow >= spaceAbove ? clampTop(belowTop, ph, anchorLeft, pw) : clampTop(aboveTop, ph, anchorLeft, pw);
        return { left: anchorLeft, top: fallbackTop };
    }

    function _scheduleActivePopoverFollow(ui) {
        if (!ui || typeof requestAnimationFrame !== 'function' || ui._tvPopoverFollowRaf) return;
        const pk = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
        const pkVis = Boolean(pk && pk.style.display !== 'none' && pk._tvLastBundle && !pk._tvAnchorRect && !ui._isPointerInClusterPicker && !ui._clusterPickerLockPos && !ui._activeClusterSelection);
        const hm = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
        const hmVis = Boolean(hm && hm.style.display !== 'none' && hm._tvManageMode && ui._activeHybridMergeMtId);
        if (!pkVis && !hmVis) return;
        ui._tvPopoverFollowRaf = requestAnimationFrame(() => {
            ui._tvPopoverFollowRaf = 0;
            try {
                const docRef = (pk && pk._tvLastDocRef) || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
                const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
                    ? ui._getMainChartPaneCanvas(docRef)
                    : (docRef ? docRef.querySelector('canvas') : null);
                const cvR = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
                const ifEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                const ifR = ifEl && ifEl.getBoundingClientRect ? ifEl.getBoundingClientRect() : { left: 0, top: 0 };
                if (!cvR) return;
                const ox = ifR.left + cvR.left;
                const oy = ifR.top + cvR.top;
                if (pkVis && pk.style.display !== 'none' && pk._tvLastBundle && !pk._tvAnchorRect && !ui._pendingTargetConfirm && !ui._isPointerInClusterPicker && !ui._clusterPickerLockPos && !ui._activeClusterSelection) {
                    const ad = (pk._tvLastBundle && pk._tvLastBundle.leaderAdapter) || pk._tvLastAdapter;
                    const m = (ad && typeof ui._getLineCanvasHitMetrics === 'function') ? ui._getLineCanvasHitMetrics(ad) : null;
                    const c = m && m.cache;
                    if (c && c.right > c.left) {
                        const liveRect = { left: ox + c.left, right: ox + c.right, top: oy + c.top, bottom: oy + (Number.isFinite(c.bottom) ? c.bottom : (c.top + 22)) };
                        const prev = pk._tvLastCurPill;
                        const changed = !prev || Math.abs(liveRect.left - prev.left) > 0.5 || Math.abs(liveRect.right - prev.right) > 0.5 || Math.abs(liveRect.top - prev.top) > 0.5 || Math.abs(liveRect.bottom - prev.bottom) > 0.5;
                        if (changed) {
                            pk._tvLastCurPill = liveRect;
                            const avoid = _collectVisibleOrderAvoidRects(ui, docRef, ox, oy, pk._tvLastBundle, liveRect);
                            const np = _computeClusterPickerPosition(pk, pk._tvLastBundle, liveRect, avoid);
                            pk.style.left = `${Math.round(np.left)}px`;
                            pk.style.top = `${Math.round(np.top)}px`;
                            ui._hoveredClusterAnchorRect = { key: pk._tvLastBundle.key, left: c.left, right: c.right, top: c.top, bottom: c.bottom };
                        }
                    }
                }
                if (hmVis && hm.style.display !== 'none' && ui._mergedTargetLines) {
                    const mtD = ui._mergedTargetLines.get(`mt_${ui._activeHybridMergeMtId}`);
                    const mtAd = mtD && (mtD.tpLine || mtD.slLine);
                    const mm = (mtAd && typeof ui._getLineCanvasHitMetrics === 'function') ? ui._getLineCanvasHitMetrics(mtAd) : null;
                    const mc = mm && mm.cache;
                    if (mc && mc.right > mc.left) {
                        const vw = window.innerWidth || 1280;
                        const vh = window.innerHeight || 800;
                        const pr = hm.getBoundingClientRect();
                        const pw = (pr && pr.width > 0) ? Math.round(pr.width) : (hm.offsetWidth || 280);
                        const ph = (pr && pr.height > 0) ? Math.round(pr.height) : (hm.offsetHeight || 140);
                        const ar = { left: ox + mc.left, right: ox + mc.right, top: oy + mc.top, bottom: oy + (Number.isFinite(mc.bottom) ? mc.bottom : (mc.top + 22)), isLeft: Boolean(mtAd._tvBaseLineLoc && mtAd._tvBaseLineLoc.isLeft) };
                        const prefL = ar.isLeft ? ar.left : (ar.right - pw);
                        const l = Math.max(8, Math.min(vw - pw - 8, Math.round(prefL)));
                        const bT = Math.round(ar.bottom + 6);
                        const aT = Math.round(ar.top - ph - 6);
                        const t = (bT + ph > vh - 12 && aT >= 8) ? aT : Math.max(8, Math.min(vh - ph - 12, bT));
                        hm.style.left = `${l}px`;
                        hm.style.top = `${t}px`;
                    }
                }
            } catch (_) {}
        });
    }

    function restoreClusterPickerAfterEdit(ui, pending, revert) {
        if (!ui || ui._pendingTargetConfirm || !pending) return;
        const saved = ui._reopenClusterAfterEdit || null;
        ui._reopenClusterAfterEdit = null;
        const tStr = pending.ticket != null ? String(pending.ticket) : '';
        if (pending.clusterBundle) {
            if (ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === tStr && !ui._activeClusterSelection) {
                ui._hoveredOrderTicket = null;
            }
            layoutOverlappingChartLines(ui);
            refreshOrderGroupHighlight(ui);
            return;
        }
        if (_getMobileViewportMetrics(ui).isMobileLayout) return;

        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const liveEntry = tStr ? entries.find(([t, d]) => d && !d.destroyed && String(t) === tStr) : null;
        const entryExists = Boolean(liveEntry);

        let liveBundle = _findLiveClusterForTicket(ui, tStr, saved && saved.key, saved && saved.role);
        if (!liveBundle && saved && saved.key && ui._tvAllEntryClustersByKey) {
            const cand = ui._tvAllEntryClustersByKey.get(String(saved.key));
            if (cand) liveBundle = _refreshClusterBundleFromEntries(ui, cand);
        }
        if (!liveBundle) {
            if (revert && ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === tStr) {
                ui._hoveredOrderTicket = null;
            }
            layoutOverlappingChartLines(ui);
            refreshOrderGroupHighlight(ui);
            return;
        }
        if (String(ui._tvExpandedClusterKey || '') === String(liveBundle.key)) return;

        const pm = ui._lastParentMouse;
        const pointerKnownChart = Boolean(ui.isMouseOverChart || (pm && (Date.now() - pm.at) < 4000));
        if (!saved && !pointerKnownChart && ui._hoveredOrderTicket == null) return;

        if (entryExists) {
            const actT = liveEntry[0];
            const d = liveEntry[1];
            const r = String(liveBundle.role || 'pos');
            const anchorAd = (r === 'tp' ? d.tpLine : (r === 'sl' ? d.slLine : (r === 'dyn' ? d.dynSlLine : (d.posLine || d.line))))
                || d.posLine || d.line || liveBundle.leaderAdapter;
            ui.isMouseOverChart = true;
            ui._hoveredOrderTicket = actT;
            ui._hoveredClusterKey = liveBundle.key;
            ui._activeClusterSelection = { bundle: liveBundle, selectedTicket: tStr };
            ui._latchedGraceUntil = Date.now() + 900;
            layoutOverlappingChartLines(ui);
            refreshOrderGroupHighlight(ui);
            renderDesktopClusterPicker(ui, liveBundle, anchorAd, null, tStr);
            if (typeof sync === 'function') sync(ui, actT, ui._hoveredOrderOrigRect || null);
            return;
        }

        // Edited ticket was closed/cancelled: still show remaining group if 2+ members remain & pointer is on chart
        if (ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === tStr) {
            ui._hoveredOrderTicket = null;
        }
        layoutOverlappingChartLines(ui);
        refreshOrderGroupHighlight(ui);
        if (liveBundle.leaderAdapter && (saved || pointerKnownChart)) {
            ui.isMouseOverChart = true;
            ui._hoveredClusterKey = liveBundle.key;
            renderDesktopClusterPicker(ui, liveBundle, liveBundle.leaderAdapter);
        }
    }

    function _getClusterRoleMeta(ui, bundle, mem, dec) {
        const d = mem && mem.data;
        const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : (mem && mem.pos)) || {};
        const role = _getMemberRole(bundle, mem);
        const mixedPrefix = bundle && bundle.hasMixedRoles
            ? (role === 'tp' ? 'TP ' : (role === 'sl' ? 'SL ' : (role === 'dyn' ? '⚡ Dyn ' : ((mem && mem.isPending) ? 'ORD ' : 'POS '))))
            : '';
        if (role === 'tp' || role === 'sl' || role === 'dyn') {
            const px = _getMemberTargetPrice(ui, p, d, role);
            let pnlSubject = p;
            if (d && d.isPendingOrderData && d.ord && d.ord.reduceOnly && (d.ord.netExitRole === 'tp' || d.ord.netExitRole === 'sl')) {
                const ordSym = String(d.ord.symbol || '').split(':').pop().toUpperCase().trim();
                const allPosList = Array.isArray(ui.positions) ? ui.positions : [];
                const parentPos = allPosList.find(pp => pp && Number(pp.ticket) === Number(d.ord.netParentTicket))
                    || allPosList.find(pp => pp && String(pp.symbol || '').split(':').pop().toUpperCase().trim() === ordSym);
                if (parentPos) pnlSubject = { ...parentPos, lots: Number(d.ord.lots || p.lots || 0) };
            }
            const estPnl = (px > 0 && ui._estimatePositionPnlAtPrice) ? Number(ui._estimatePositionPnlAtPrice(pnlSubject, px) || 0) : 0;
            const sign = estPnl >= 0 ? '+' : '-';
            const col = role === 'tp' ? '#089981' : (estPnl > 0.004 ? '#089981' : '#f23645');
            const kindPrefix = mixedPrefix || (role === 'dyn' ? '⚡' : '');
            const cSym = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
            return {
                sub: `${kindPrefix}${px > 0 ? px.toFixed(dec) : ''}`,
                val: `${sign}${cSym}${Math.abs(estPnl).toFixed(2)}`,
                valCol: col,
            };
        }
        const mPx = Number((d && d.isPendingOrderData && d.ord && !d.pos ? d.ord.price : p.open_price) || 0);
        const isPend = Boolean((mem && mem.isPending) || (bundle && !bundle.hasMixedRoles && bundle.isPending) || (d && d.isPendingOrderData && d.ord && !d.pos));
        const mPnl = isPend ? 0 : _getLivePosPnl(ui, p);
        const ordTypeTxt = (d && d.ord && String(d.ord.type || d.ord.orderType || 'LIMIT').toUpperCase().replace(/_/g, ' ')) || 'LIMIT';
        const cSym = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
        return {
            sub: `${mixedPrefix}${mPx > 0 ? mPx.toFixed(dec) : ''}`,
            val: isPend ? ordTypeTxt : `${mPnl >= 0 ? '+' : '-'}${cSym}${Math.abs(mPnl).toFixed(2)}`,
            valCol: isPend ? ((mem && mem.isBuy != null) ? (mem.isBuy ? '#2962ff' : '#f23645') : bundle.accent) : (mPnl >= 0 ? '#089981' : '#f23645'),
        };
    }

    function _removeSingleClusterMember(ui, bundle, mem) {
        if (!ui || !bundle || !mem) return;
        const d = mem.data;
        const p = (d && d.pos) ? d.pos : ((d && d.ord) ? ui._asPositionLikeForOrd(d.ord) : mem.pos);
        if (!p || !window.TradingEngine) return;
        const role = _getMemberRole(bundle, mem);
        if (role === 'pos') {
            const memPend = Boolean(mem.isPending || bundle.isPending || (d && d.isPendingOrderData && d.ord && !d.pos));
            if (memPend && d && d.ord) {
                ui._queueCancelOrderConfirm(d, d.ord, d.line);
            } else if (d && d.pos) {
                ui._queueClosePositionConfirm(d, d.pos, d.posLine);
            }
            return;
        }
        if (role === 'tp' || role === 'sl') {
            if (d && d.isPendingOrderData && d.ord && typeof ui._queuePendingTargetConfirm === 'function') {
                ui._queuePendingTargetConfirm(d, d.ord, { [role]: 0 }, role === 'tp' ? d.tpLine : d.slLine);
            } else if (typeof ui._queueTargetConfirm === 'function') {
                ui._queueTargetConfirm(d, p, { [role]: 0 }, role === 'tp' ? d.tpLine : d.slLine);
            }
            return;
        }
        if (role === 'dyn' && typeof ui._queueDynSlConfirm === 'function') {
            ui._queueDynSlConfirm(d, p, 0, d && d.dynSlLine);
        }
    }

    function hideClusterSideRail(ui) {
        const rail = document.getElementById('tv-cluster-side-rail');
        if (rail) rail.style.display = 'none';
        if (ui && ui._hoveredOrderTicket == null && !ui._pendingTargetConfirm) {
            const hadSel = Boolean(ui._activeClusterSelection);
            ui._activeClusterSelection = null;
            const pkKeep = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            const keepOpen = Boolean(
                ui._isPointerInClusterPicker
                || ui._hoveredClusterKey
                || (pkKeep && pkKeep.style.display !== 'none' && pkKeep.matches && pkKeep.matches(':hover'))
            );
            if (hadSel && !keepOpen) hideDesktopClusterPicker(ui);
        }
    }

    function syncClusterSideRail(ui, iframeDocOverride = null) {
        const oldRail = document.getElementById('tv-cluster-side-rail');
        if (oldRail) oldRail.style.display = 'none';
        const sel = ui && ui._activeClusterSelection;
        const activeT = ui && (ui._hoveredOrderTicket ?? (ui._pendingTargetConfirm && ui._pendingTargetConfirm.ticket));
        if (ui && ui._pendingTargetConfirm) {
            ui._activeClusterSelection = null;
            hideDesktopClusterPicker(ui);
            return;
        }
        if (!sel || !sel.bundle || activeT == null || _getMobileViewportMetrics(ui).isMobileLayout) {
            hideClusterSideRail(ui);
            return;
        }
        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const entryMap = new Map(entries.map(([t, d]) => [String(t), d]));
        const liveBundle = _refreshClusterBundleFromEntries(ui, sel.bundle);
        const actMem = liveBundle ? _findBundleMember(liveBundle, sel.selectedMemberKey, activeT, sel.selectedRole) : null;
        if (!liveBundle || !actMem) {
            ui._activeClusterSelection = null;
            hideClusterSideRail(ui);
            return;
        }
        const actD = entryMap.get(String(activeT));
        const r = _getMemberRole(liveBundle, actMem);
        const anchorAd = (actD
            ? (r === 'tp' ? actD.tpLine : (r === 'sl' ? actD.slLine : (r === 'dyn' ? actD.dynSlLine : (actD.posLine || actD.line)))) || actD.posLine || actD.line || actD.slLine || actD.tpLine || actD.dynSlLine
            : null) || actMem.adapter || liveBundle.leaderAdapter;
        sel.bundle = liveBundle;
        const pkExistingRail = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
        const pkSameOpen = Boolean(
            pkExistingRail
            && pkExistingRail.style.display !== 'none'
            && pkExistingRail._tvBundle
            && String(pkExistingRail._tvBundle.key) === String(liveBundle.key)
        );
        let anchorOverride = pkSameOpen
            ? (pkExistingRail._tvLaunchRect || pkExistingRail._tvAnchorRect || pkExistingRail._tvLastCurPill || (liveBundle.isCandleGroup ? _getClusterViewportAnchorRect(ui, pkExistingRail) : null))
            : null;
        if (liveBundle.isUniversal) {
            const up = document.getElementById('tv-universal-orders-pill');
            if (up) {
                const ur = up.getBoundingClientRect();
                if (ur && ur.width > 0) anchorOverride = { left: ur.left, right: ur.right, top: ur.top, bottom: ur.bottom };
            }
        }
        renderDesktopClusterPicker(ui, liveBundle, anchorAd, iframeDocOverride, activeT, anchorOverride);
    }

    function collapseExpandedCluster(ui) {
        if (!ui) return;
        ui._tvExpandedClusterKey = null;
        ui._tvExpandedNoticeSig = '';
        ui._hoveredClusterKey = null;
        ui._activeClusterSelection = null;
        ui._mobileClusterKey = null;
        ui._touchHoverPinned = false;
        ui._touchPinnedTicket = null;
        hideDesktopClusterPicker(ui);
        hideMobileOrderHud(ui);
        hideCrosshairQuickRail(ui);
        if (window.TVNotify && typeof window.TVNotify.dismiss === 'function') {
            window.TVNotify.dismiss('tv-expanded-cluster-bar');
        }
        const bar = document.getElementById('tv-expanded-cluster-bar');
        if (bar) bar.style.display = 'none';
        if (typeof ui._applyChartHoverState === 'function' && ui._hoveredOrderTicket != null) {
            ui._applyChartHoverState(null, null, null, null);
        }
        layoutOverlappingChartLines(ui);
        refreshOrderGroupHighlight(ui);
        if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
    }

    function syncExpandedClusterBar(ui) {
        const expKey = ui && ui._tvExpandedClusterKey ? String(ui._tvExpandedClusterKey) : '';
        const expCluster = (expKey && ui._tvAllEntryClustersByKey) ? ui._tvAllEntryClustersByKey.get(expKey) : null;
        const barFallback = document.getElementById('tv-expanded-cluster-bar');
        if (!expCluster || (ui && ui._pendingTargetConfirm)) {
            if (expKey && !expCluster && ui) ui._tvExpandedClusterKey = null;
            if (ui) ui._tvExpandedNoticeSig = '';
            if (window.TVNotify && typeof window.TVNotify.dismiss === 'function') {
                window.TVNotify.dismiss('tv-expanded-cluster-bar');
            }
            if (barFallback) barFallback.style.display = 'none';
            return;
        }
        const sig = `${expCluster.key}:${expCluster.count}`;
        if (window.TVNotify && typeof window.TVNotify.show === 'function') {
            if (barFallback) barFallback.style.display = 'none';
            const existing = document.querySelector('.tv-nb-bar[data-notice-id="tv-expanded-cluster-bar"]');
            if (ui._tvExpandedNoticeSig === sig && existing) return;
            ui._tvExpandedNoticeSig = sig;
            const roleLbl = expCluster.role === 'tp' ? 'TPs' : (expCluster.role === 'sl' ? 'SLs' : (expCluster.role === 'dyn' ? 'Dyn SLs' : 'orders'));
            window.TVNotify.show({
                id: 'tv-expanded-cluster-bar',
                message: `Showing ×${expCluster.count} ${roleLbl} (${formatClusterQty(expCluster)})`,
                type: expCluster.isMixed ? 'info' : (expCluster.isBuy ? 'info' : 'error'),
                priority: 'normal',
                durationMs: 0,
                closable: false,
                replaceMessage: true,
                icon: '⊞',
                actions: [{
                    label: `Bundle ×${expCluster.count}`,
                    primary: true,
                    onClick: () => collapseExpandedCluster(ui),
                }],
            });
            return;
        }
        let bar = barFallback;
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'tv-expanded-cluster-bar';
            document.body.appendChild(bar);
        }
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const sideCol = expCluster.isMixed ? '#2962ff' : (expCluster.isBuy ? '#2962ff' : '#f23645');
        const bgCol = isDark ? 'rgba(30,34,45,0.96)' : 'rgba(255,255,255,0.98)';
        const textCol = isDark ? '#d1d4dc' : '#131722';
        bar.style.cssText = `
            position: fixed;
            right: 14px;
            top: calc(env(safe-area-inset-top, 0px) + 52px);
            z-index: 10042;
            display: inline-flex;
            align-items: center;
            gap: 10px;
            padding: 6px 10px;
            border-radius: 8px;
            background: ${bgCol};
            border: 1.5px solid ${sideCol};
            border-left: 5px solid ${sideCol};
            box-shadow: ${isDark ? '0 4px 14px rgba(0,0,0,0.45)' : '0 4px 14px rgba(15,23,42,0.14)'};
            color: ${textCol};
            font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
            font-size: 12px;
            font-weight: 700;
        `;
        if (ui._tvExpandedNoticeSig === sig && bar.querySelector('#tv-expanded-cluster-collapse')) return;
        ui._tvExpandedNoticeSig = sig;
        bar.innerHTML = `
            <span>Showing &#215;${expCluster.count} (${formatClusterQty(expCluster)})</span>
            <button id="tv-expanded-cluster-collapse" type="button" style="height:24px;padding:0 10px;border:none;border-radius:6px;background:${sideCol};color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;touch-action:manipulation;">Bundle &#215;${expCluster.count}</button>
        `;
        const btn = bar.querySelector('#tv-expanded-cluster-collapse');
        if (btn) btn.onclick = () => collapseExpandedCluster(ui);
    }

    function saveClusterReturnSnapshot(ui, picker, bundle, adapter, docRef, activeRowKey = null, isMobile = false) {
        if (!ui || !bundle) return null;
        const mNow = _getMobileViewportMetrics(ui);
        const snap = {
            key: String(bundle.key || ''),
            label: (bundle.hasMixedRoles && bundle.roleCounts) ? (_formatClusterRoleTag(bundle, 'ORD') || `×${bundle.count || ''}`) : `×${bundle.count || (bundle.members ? bundle.members.length : '')}`,
            bundle,
            adapter,
            docRef,
            launchRect: (picker && (picker._tvLaunchRect || picker._tvAnchorRect || picker._tvLastCurPill)) || null,
            lockPos: ui._clusterPickerLockPos ? { left: ui._clusterPickerLockPos.left, top: ui._clusterPickerLockPos.top } : null,
            sideFilter: ui._clusterSideFilter || 'all',
            pnlFilter: ui._clusterPnlFilter || 'all',
            sortMode: ui._clusterSortMode || 'default',
            searchText: ui._clusterSearchText || '',
            activeRowKey: activeRowKey || null,
            isMobile: Boolean(isMobile || (!picker && (mNow.isMobileLayout || mNow.isTouchMode)))
        };
        ui._returnClusterSnapshot = snap;
        return snap;
    }

    function restoreLastClusterPicker(ui) {
        if (!ui || !ui._returnClusterSnapshot) return false;
        const snap = ui._returnClusterSnapshot;
        ui._returnClusterSnapshot = null;
        let liveBundle = (snap.key === 'universal:all' || (snap.bundle && snap.bundle.isUniversal))
            ? _buildUniversalAllOrdersBundle(ui)
            : _refreshClusterBundleFromEntries(ui, snap.bundle);
        if (!liveBundle && snap.bundle && Array.isArray(snap.bundle.tickets) && snap.bundle.tickets.length > 0) {
            liveBundle = _findLiveClusterForTicket(ui, snap.bundle.tickets[0], snap.key, snap.bundle.role || 'pos');
        }
        if (!liveBundle && ui._tvAllEntryClustersByKey && snap.key) {
            const cand = ui._tvAllEntryClustersByKey.get(String(snap.key));
            if (cand) liveBundle = _refreshClusterBundleFromEntries(ui, cand);
        }
        if (!liveBundle) return false;
        ui._clusterSideFilter = snap.sideFilter || 'all';
        ui._clusterPnlFilter = snap.pnlFilter || 'all';
        ui._clusterSortMode = snap.sortMode || 'default';
        ui._clusterSearchText = snap.searchText || '';
        const mNow = _getMobileViewportMetrics(ui);
        if (snap.isMobile) {
            ui._mobileClusterKey = liveBundle.isUniversal ? 'universal:all' : String(liveBundle.key);
            ui._touchHoverPinned = true;
            ui._touchPinnedKind = null;
            ui._touchPinnedTicket = null;
            syncMobileClusterHud(ui, liveBundle, mNow);
            return true;
        }
        ui._hoveredClusterKey = liveBundle.key;
        ui._clusterPickerLockPos = snap.lockPos ? { ...snap.lockPos } : null;
        ui._isPointerInClusterPicker = true;
        renderDesktopClusterPicker(ui, liveBundle, liveBundle.leaderAdapter || snap.adapter, snap.docRef || null, null, snap.launchRect || null);
        return true;
    }

    function renderDesktopClusterPicker(ui, bundle, adapter, iframeDoc = null, activeTicketOverride = null, anchorRectOverride = null) {
        const existingPicker = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
        const isSameOpenPicker = Boolean(
            existingPicker
            && existingPicker.style.display !== 'none'
            && existingPicker._tvBundle
            && bundle
            && String(existingPicker._tvBundle.key) === String(bundle.key)
        );
        const keepSameAnchor = Boolean(isSameOpenPicker && (ui?._isPointerInClusterPicker || ui?._activeClusterSelection || bundle?.isCandleGroup || bundle?.isUniversal));
        let effectiveAnchor = anchorRectOverride || (keepSameAnchor ? (existingPicker._tvLaunchRect || existingPicker._tvAnchorRect || existingPicker._tvLastCurPill || null) : null);
        if (!ui || !bundle || (!adapter && !effectiveAnchor) || ui._pendingTargetConfirm) {
            if (ui && ui._pendingTargetConfirm) ui._activeClusterSelection = null;
            hideDesktopClusterPicker(ui);
            return;
        }
        const hmCurPop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
        if (hmCurPop && hmCurPop.style.display !== 'none') {
            const sameClusterHoverPop = Boolean(hmCurPop._tvFromClusterKey && String(hmCurPop._tvFromClusterKey) === String(bundle.key));
            if (!hmCurPop._tvExplicitOpen && !ui._isPointerInHybridMergePopover && !sameClusterHoverPop) {
                window.TVDraftOrderModes?.hideHybridMergePopover?.(ui);
            }
        }
        if (typeof ui._clearOrderHoverDwell === 'function') ui._clearOrderHoverDwell();
        ensureParentCorridorBridge(ui);
        const docRef = iframeDoc || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
        const m = (!effectiveAnchor && adapter && typeof ui._getLineCanvasHitMetrics === 'function') ? ui._getLineCanvasHitMetrics(adapter) : null;
        const c = m && m.cache;
        const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
            ? ui._getMainChartPaneCanvas(docRef)
            : (docRef ? docRef.querySelector('canvas') : null);
        const cvRect = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
        const iframeEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
        const ifRect = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : { left: 0, top: 0 };
        if (!effectiveAnchor && (!c || !cvRect)) {
            const fallbackAnchor = isSameOpenPicker
                ? (existingPicker._tvLaunchRect || existingPicker._tvAnchorRect || existingPicker._tvLastCurPill || null)
                : null;
            if (fallbackAnchor) {
                effectiveAnchor = fallbackAnchor;
            } else {
                hideDesktopClusterPicker(ui);
                return;
            }
        }

        const originLeft = ifRect.left + (cvRect ? cvRect.left : 0);
        const originTop = ifRect.top + (cvRect ? cvRect.top : 0);
        const pillLeft = effectiveAnchor ? effectiveAnchor.left : (originLeft + c.left);
        const pillRight = effectiveAnchor ? effectiveAnchor.right : (originLeft + c.right);
        const pillTop = effectiveAnchor ? effectiveAnchor.top : (originTop + c.top);
        const pillBottom = effectiveAnchor ? effectiveAnchor.bottom : (originTop + (Number.isFinite(c.bottom) ? c.bottom : (c.top + 22)));
        const curPillRect = {
            left: pillLeft,
            right: pillRight,
            top: pillTop,
            bottom: pillBottom,
            localLeft: effectiveAnchor && Number.isFinite(effectiveAnchor.localLeft) ? effectiveAnchor.localLeft : (c && Number.isFinite(c.left) ? c.left : undefined),
            localRight: effectiveAnchor && Number.isFinite(effectiveAnchor.localRight) ? effectiveAnchor.localRight : (c && Number.isFinite(c.right) ? c.right : undefined),
            localTop: effectiveAnchor && Number.isFinite(effectiveAnchor.localTop) ? effectiveAnchor.localTop : (c && Number.isFinite(c.top) ? c.top : undefined),
            localBottom: effectiveAnchor && Number.isFinite(effectiveAnchor.localBottom) ? effectiveAnchor.localBottom : (c && Number.isFinite(c.bottom) ? c.bottom : undefined),
        };
        if (String(ui._hoveredClusterKey || '') !== String(bundle.key)) {
            ui._clusterPickerLockPos = null;
            ui._clusterSideFilter = 'all';
            ui._clusterPnlFilter = 'all';
            ui._clusterSortMode = 'default';
            ui._clusterSearchText = '';
            if (existingPicker) {
                existingPicker._tvPendingRowCloseKey = null;
                existingPicker._tvLaunchRect = null;
            }
        }
        const fRes = _filterAndSortClusterMembers(ui, bundle);
        const curFilter = fRes.curFilter;
        const pnlFilter = fRes.pnlFilter;
        const sortMode = fRes.sortMode;
        const searchQuery = fRes.query;
        const showExtra = fRes.showExtra;
        const canFilterPending = Boolean(bundle.isUniversal && bundle.pendingCount > 0 && bundle.execCount > 0);
        ui._clusterSideFilter = curFilter;
        const filteredMembers = fRes.members;
        const actionBundle = fRes.bundle;

        ui._hoveredClusterKey = bundle.key;
        ui._hoveredClusterAnchorRect = effectiveAnchor
            ? {
                key: bundle.key,
                fixedViewportRect: curPillRect,
                left: Number.isFinite(effectiveAnchor.localLeft) ? effectiveAnchor.localLeft : (c && Number.isFinite(c.left) ? c.left : -9999),
                right: Number.isFinite(effectiveAnchor.localRight) ? effectiveAnchor.localRight : (c && Number.isFinite(c.right) ? c.right : -9999),
                top: Number.isFinite(effectiveAnchor.localTop) ? effectiveAnchor.localTop : (c && Number.isFinite(c.top) ? c.top : -9999),
                bottom: Number.isFinite(effectiveAnchor.localBottom) ? effectiveAnchor.localBottom : (c && Number.isFinite(c.bottom) ? c.bottom : -9999)
            }
            : {
                key: bundle.key,
                left: c.left,
                right: c.right,
                top: c.top,
                bottom: c.bottom,
            };

        ensureConfirmCardCss();
        let picker = document.getElementById('tv-cluster-picker');
        if (!picker) {
            picker = document.createElement('div');
            picker.id = 'tv-cluster-picker';
            picker.setAttribute('role', 'region');
            picker.setAttribute('aria-label', 'Clustered orders');
            document.body.appendChild(picker);
        }

        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const accent = bundle.accent || (bundle.isBuy ? '#2962ff' : '#f23645');
        const cardBg = isDark ? '#1e222d' : '#ffffff';
        const wrapBg = isDark ? 'rgba(22,26,35,0.96)' : 'rgba(255,255,255,0.97)';
        const textCol = isDark ? '#d1d4dc' : '#131722';
        const mutedCol = isDark ? '#787b86' : '#6a6d78';
        const hairCol = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(19,23,34,0.10)';
        const sym = (bundle.members[0] && bundle.members[0].pos && bundle.members[0].pos.symbol) || ui.currentSymbol;
        const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2;
        const roleTag = _formatClusterRoleTag(bundle, 'ORD');
        const activeSel = ui._activeClusterSelection;
        const activeRowKey = (activeSel && activeSel.selectedMemberKey) ? String(activeSel.selectedMemberKey) : null;
        const activeRowT = activeTicketOverride != null ? String(activeTicketOverride) : (ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : null);

        const cSym = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
        const dispBundle = actionBundle;
        const dispHasPos = Boolean(dispBundle.hasMixedRoles && dispBundle.roles && dispBundle.roles.includes('pos'));
        const headerSum = dispHasPos
            ? (() => {
                const liveTot = dispBundle.members
                    .filter(m => _getMemberRole(dispBundle, m) === 'pos' && !m.isPending && !(m.data && m.data.isPendingOrderData && m.data.ord && !m.data.pos))
                    .reduce((s, m) => s + _getLivePosPnl(ui, (m.data && m.data.pos) || m.pos), 0);
                return `${liveTot >= 0 ? '+' : '-'}${cSym}${Math.abs(liveTot).toFixed(2)}`;
            })()
            : ((dispBundle.hasMixedRoles || dispBundle.role === 'tp' || dispBundle.role === 'sl' || dispBundle.role === 'dyn')
                ? (() => {
                    const tot = dispBundle.hasMixedRoles
                        ? sumClusterTargetPnl(ui, dispBundle, dispBundle.role)
                        : (ui._sumClusterTargetPnl ? ui._sumClusterTargetPnl(dispBundle, dispBundle.role) : 0);
                    return `${tot >= 0 ? '+' : '-'}${cSym}${Math.abs(tot).toFixed(2)}`;
                })()
                : (dispBundle.isPending
                    ? `${dispBundle.count} Pending`
                    : (() => {
                        const liveTot = dispBundle.members.reduce((s, m) => s + _getLivePosPnl(ui, (m.data && m.data.pos) || m.pos), 0);
                        return `${liveTot >= 0 ? '+' : '-'}${cSym}${Math.abs(liveTot).toFixed(2)}`;
                    })()));

        picker._tvBundle = bundle;
        picker._tvActionBundle = actionBundle;
        picker._tvDocRef = docRef;
        if (!picker._tvLaunchRect) picker._tvLaunchRect = curPillRect;
        picker._tvAnchorRect = effectiveAnchor ? curPillRect : (picker._tvLaunchRect || null);
        picker._tvActiveRowT = activeRowT;
        picker._tvLastBundle = bundle;
        picker._tvLastAdapter = adapter;
        picker._tvLastDocRef = docRef;
        picker._tvLastCurPill = curPillRect;

        picker.onmouseenter = () => {
            ui._isPointerInClusterPicker = true;
            if (ui._clusterHoverExitTimer) {
                clearTimeout(ui._clusterHoverExitTimer);
                ui._clusterHoverExitTimer = null;
            }
            if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
            if (!ui._clusterPickerLockPos && picker.style.display !== 'none') {
                const rEnter = picker.getBoundingClientRect ? picker.getBoundingClientRect() : null;
                if (rEnter && rEnter.width > 0) {
                    ui._clusterPickerLockPos = { left: Math.round(rEnter.left), top: Math.round(rEnter.top) };
                }
            }
        };
        picker.onmousemove = () => {
            ui._isPointerInClusterPicker = true;
            if (ui._clusterHoverExitTimer) {
                clearTimeout(ui._clusterHoverExitTimer);
                ui._clusterHoverExitTimer = null;
            }
            if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
        };
        picker.onmouseleave = (ev) => {
            ui._isPointerInClusterPicker = false;
            const rel = ev && ev.relatedTarget;
            if (rel && rel.closest && rel.closest('#tv-cluster-picker, #tv-hybrid-merge-popover, #tv-cp-close-menu, #tv-target-confirm-bar, #tv-target-confirm-actions')) return;
            const activeSelT = picker._tvActiveRowT ?? activeTicketOverride ?? ui._hoveredOrderTicket ?? (ui._activeClusterSelection && ui._activeClusterSelection.selectedTicket);
            if (ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
                ui._lastParentMouse = { clientX: ev.clientX, clientY: ev.clientY, at: Date.now() };
            }
            if (ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) && (isPointInClusterHoverZone(ui, ev.clientX, ev.clientY) || isPointInHybridHoverZone(ui, ev.clientX, ev.clientY))) {
                ui.isMouseOverChart = true;
                ui._latchedGraceUntil = Date.now() + 450;
                if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                return;
            }
            if (ui._activeClusterSelection && activeSelT != null) {
                const docNow = picker._tvDocRef || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
                const cvNow = (docNow && typeof ui._getMainChartPaneCanvas === 'function') ? ui._getMainChartPaneCanvas(docNow) : (docNow ? docNow.querySelector('canvas') : null);
                const cvR = cvNow && cvNow.getBoundingClientRect ? cvNow.getBoundingClientRect() : null;
                const ifN = ui.widget && ui.widget._iFrame;
                const ifR = ifN && ifN.getBoundingClientRect ? ifN.getBoundingClientRect() : { left: 0, top: 0 };
                if (ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) && cvR) {
                    const lx = ev.clientX - (ifR.left + cvR.left);
                    const ly = ev.clientY - (ifR.top + cvR.top);
                    ui._lastChartLocalX = lx;
                    ui._lastChartLocalY = ly;
                    if (lx >= 0 && lx <= cvR.width + 90 && ly >= 0 && ly <= cvR.height && isInOrderCorridor(ui, activeSelT, lx, ly)) {
                        ui.isMouseOverChart = true;
                        ui._latchedGraceUntil = Date.now() + 400;
                        if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                        if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                        return;
                    }
                }
            }
            if (ui._clusterHoverExitTimer) clearTimeout(ui._clusterHoverExitTimer);
            const hmOpenExit = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
            const exitDelayMs = (hmOpenExit && hmOpenExit.style.display !== 'none') ? 380 : 220;
            ui._clusterHoverExitTimer = setTimeout(() => {
                ui._clusterHoverExitTimer = null;
                if (ui._isPointerInClusterPicker || ui._isPointerInHybridMergePopover || shouldKeepHoverAlive(ui) || ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return;
                dismissClusterAndHover(ui, picker._tvDocRef);
            }, exitDelayMs);
        };

        const pendingRowKey = picker._tvPendingRowCloseKey != null ? String(picker._tvPendingRowCloseKey) : '';
        const structKey = `${bundle.key}:${bundle.execCount || 0}:${bundle.pendingCount || 0}:${cSym}:${curFilter}:${pnlFilter}:${sortMode}:${searchQuery}:${pendingRowKey}:${filteredMembers.map(x => `${_getMemberKey(bundle, x)}:${x.isBuy ? 1 : 0}:${(x.pos && x.pos.lots) || 0}`).join(',')}:${isDark ? 1 : 0}:${roleTag}:${filteredMembers.map(x => _getClusterRowProtTagsHtml(ui, bundle, x, dec, isDark)).join('|')}`;
        if (picker.style.display !== 'none' && picker._tvStructKey === structKey) {
            const sumEl = picker.querySelector('#tv-cp-sum');
            if (sumEl) sumEl.textContent = headerSum;
            picker.querySelectorAll('.tv-cp-row').forEach((rEl) => {
                const mem = _findBundleMember(bundle, rEl.getAttribute('data-mkey'), rEl.getAttribute('data-ticket'), rEl.getAttribute('data-role'));
                if (!mem) return;
                const p = mem.pos || {};
                const mRole = _getMemberRole(bundle, mem);
                const mKey = _getMemberKey(bundle, mem);
                const memBuy = mem.isBuy != null ? Boolean(mem.isBuy) : String(p.type || 'BUY').toUpperCase().includes('BUY');
                const memColor = mRole === 'tp' ? '#089981' : (mRole === 'sl' ? '#f97316' : (mRole === 'dyn' ? '#8b5cf6' : (memBuy ? '#2962ff' : '#f23645')));
                const isAct = activeRowKey ? (mKey === activeRowKey) : (activeRowT != null && String(mem.ticket) === activeRowT);
                rEl.style.border = isAct ? `1.5px solid ${memColor}` : `1px solid ${memColor}88`;
                rEl.style.background = isAct ? (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.04)') : cardBg;
                const meta = _getClusterRoleMeta(ui, bundle, mem, dec);
                const subEl = rEl.querySelector('.tv-cp-sub');
                const valEl = rEl.querySelector('.tv-cp-val');
                if (subEl) subEl.textContent = meta.sub;
                if (valEl) { valEl.textContent = meta.val; valEl.style.color = meta.valCol; }
            });
            // Keep constant position while pointer is interacting with picker or for candle/universal groups
            const vwEarly = window.innerWidth || 1280;
            const vhEarly = window.innerHeight || 800;
            const pREarly = picker.getBoundingClientRect();
            const pwEarly = (pREarly && pREarly.width > 0) ? Math.round(pREarly.width) : (picker.offsetWidth || 260);
            const phEarly = (pREarly && pREarly.height > 0) ? Math.round(pREarly.height) : (picker.offsetHeight || 140);
            const keepLockedEarly = Boolean(ui._clusterPickerLockPos && (bundle.isUniversal || bundle.isCandleGroup || ui._isPointerInClusterPicker || ui._activeClusterSelection));
            if (keepLockedEarly) {
                picker.style.left = `${Math.max(8, Math.min(vwEarly - pwEarly - 8, ui._clusterPickerLockPos.left))}px`;
                picker.style.top = `${Math.max(8, Math.min(vhEarly - phEarly - 12, ui._clusterPickerLockPos.top))}px`;
            } else {
                const avoidEarly = _collectVisibleOrderAvoidRects(ui, docRef, originLeft, originTop, bundle, curPillRect);
                const nextPos = _computeClusterPickerPosition(picker, bundle, curPillRect, avoidEarly);
                picker.style.left = `${Math.round(nextPos.left)}px`;
                picker.style.top = `${Math.round(nextPos.top)}px`;
                ui._clusterPickerLockPos = (bundle.isUniversal || bundle.isCandleGroup) ? { left: Math.round(nextPos.left), top: Math.round(nextPos.top) } : null;
            }
            return;
        }
        picker._tvStructKey = structKey;
        _traceOrderThrottled(`cp_open:${structKey}`, 120, 'cluster', `cluster_picker_open ${bundle.key} ×${bundle.count}`, {
            clusterKey: bundle.key,
            role: bundle.role,
            count: bundle.count,
            isMixed: Boolean(bundle.isMixed),
            filter: curFilter,
            pnlFilter,
            sortMode
        });
        const prevListEl = picker.querySelector('#tv-cp-list');
        const prevScrollTop = prevListEl ? prevListEl.scrollTop : 0;
        const searchFocused = Boolean(document.activeElement && document.activeElement.id === 'tv-cp-search');

        const volHtml = bundle.isMixed
            ? ''
            : `<span style="padding:1px 5px;border-radius:3px;background:${accent};color:#fff;font-size:10px;font-weight:700;">${bundle.buyLots > 0 ? '+' : '-'}${bundle.totalLots}</span>`;

        const tabStyle = (k, col) => {
            const on = curFilter === k;
            return `height:18px;padding:0 5px;border:1px solid ${on ? col : hairCol};border-radius:3px;background:${on ? `${col}1f` : 'transparent'};color:${on ? col : mutedCol};font-size:10px;font-weight:${on ? 800 : 700};cursor:pointer;white-space:nowrap;`;
        };
        const showTabs = bundle.isMixed || canFilterPending;
        const leftHeaderHtml = showTabs
            ? `<span style="display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;white-space:nowrap;min-width:0;">
                <button type="button" class="tv-cp-tab" data-filter="all" style="${tabStyle('all', textCol)}">${bundle.hasMixedRoles && bundle.roleCounts && roleTag ? `All ${roleTag}` : `All &#215;${bundle.count}${roleTag ? ' ' + roleTag : ''}`}</button>
                ${bundle.isMixed ? `<button type="button" class="tv-cp-tab" data-filter="buy" style="${tabStyle('buy', '#2962ff')}">+${bundle.buyLots} &#215;${bundle.buyCount}</button>` : ''}
                ${bundle.isMixed ? `<button type="button" class="tv-cp-tab" data-filter="sell" style="${tabStyle('sell', '#f23645')}">-${bundle.sellLots} &#215;${bundle.sellCount}</button>` : ''}
                ${canFilterPending ? `<button type="button" class="tv-cp-tab" data-filter="pending" style="${tabStyle('pending', '#6366f1')}">Pend &#215;${bundle.pendingCount}</button>` : ''}
                <span id="tv-cp-sum" style="margin-left:2px;color:${mutedCol};font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;">${headerSum}</span>
            </span>`
            : `<span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;flex-wrap:nowrap;white-space:nowrap;flex-shrink:0;">
                ${volHtml}
                <span>${dispBundle.hasMixedRoles && dispBundle.roleCounts ? roleTag : `&#215;${dispBundle.count}${roleTag ? ' ' + roleTag : ''}`}</span>
                <span id="tv-cp-sum" style="color:${mutedCol};font-variant-numeric:tabular-nums;white-space:nowrap;">${headerSum}</span>
            </span>`;

        const extraBarHtml = showExtra
            ? (() => {
                const pnlTabSt = (k, col) => {
                    const on = pnlFilter === k;
                    return `height:18px;padding:0 5px;border:1px solid ${on ? col : hairCol};border-radius:3px;background:${on ? `${col}1f` : 'transparent'};color:${on ? col : mutedCol};font-size:9.5px;font-weight:${on ? 800 : 700};cursor:pointer;white-space:nowrap;`;
                };
                const sortLbl = sortMode === 'pnl_desc' ? 'P&L &#8595;' : (sortMode === 'pnl_asc' ? 'P&L &#8593;' : 'Sort &#8597;');
                const safeQ = String(ui._clusterSearchText || '').replace(/"/g, '&quot;');
                return `
                    <div id="tv-cp-subbar" style="display:flex;align-items:center;justify-content:space-between;gap:4px;padding:2px 3px 3px;border-bottom:1px solid ${hairCol};">
                        <span style="display:inline-flex;align-items:center;gap:3px;flex-wrap:nowrap;">
                            ${bundle.execCount > 0 ? `<button type="button" class="tv-cp-pnl-tab" data-pnl="win" style="${pnlTabSt('win', '#089981')}">+Win &#215;${fRes.winCount}</button>` : ''}
                            ${bundle.execCount > 0 ? `<button type="button" class="tv-cp-pnl-tab" data-pnl="loss" style="${pnlTabSt('loss', '#f23645')}">-Loss &#215;${fRes.lossCount}</button>` : ''}
                            <button id="tv-cp-sort" type="button" title="Toggle sort order" style="${pnlTabSt(sortMode !== 'default' ? sortMode : '__off', accent)}">${sortLbl}</button>
                        </span>
                        <input id="tv-cp-search" type="search" value="${safeQ}" placeholder="Filter # / px…" style="width:94px;height:18px;padding:0 5px;border:1px solid ${hairCol};border-radius:3px;background:${cardBg};color:${textCol};font-size:10px;outline:none;box-sizing:border-box;" />
                    </div>
                `;
            })()
            : '';

        const symFreeCache = new Map();
        const getPoolFreeFor = (mt) => {
            if (!mt || !mt.symbol) return 0;
            const sk = `${mt.symbol}:${mt.role}`;
            if (symFreeCache.has(sk)) return symFreeCache.get(sk);
            const sum = window.TradingEngine?.getExitPoolSummary?.(mt.symbol);
            const free = sum && sum[mt.role] ? Math.max(0, Math.round(Number(sum[mt.role].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
            symFreeCache.set(sk, free);
            return free;
        };
        const rowsHtml = filteredMembers.length
            ? filteredMembers.map((mem) => {
                const p = mem.pos || {};
                const mRole = _getMemberRole(bundle, mem);
                const memKey = _getMemberKey(bundle, mem);
                const isPoolRow = Boolean(mem.data && mem.data.isMergedTargetEntry && mem.data.mergedTarget);
                const poolMt = isPoolRow ? mem.data.mergedTarget : null;
                const memBuy = mem.isBuy != null ? Boolean(mem.isBuy) : String(p.type || 'BUY').toUpperCase().includes('BUY');
                const memColor = mRole === 'tp' ? '#089981' : (mRole === 'sl' ? '#f97316' : (mRole === 'dyn' ? '#8b5cf6' : (memBuy ? '#2962ff' : '#f23645')));
                const rawT = String(mem.ticket || '');
                const isNetSplitRow = Boolean(mem.data && mem.data.isPendingOrderData && mem.data.ord && mem.data.ord.reduceOnly && (mem.data.ord.netExitRole === 'tp' || mem.data.ord.netExitRole === 'sl'));
                const shortT = isPoolRow ? `POOL ${mRole.toUpperCase()}` : (isNetSplitRow ? `SPLIT ${mRole.toUpperCase()}` : `#${rawT.length > 4 ? rawT.slice(-4) : rawT}`);
                const mLots = (isPoolRow || isNetSplitRow) ? String(Number((poolMt ? poolMt.lots : p.lots) || 0)) : `${memBuy ? '+' : '-'}${Number(p.lots || 0)}`;
                const meta = _getClusterRoleMeta(ui, bundle, mem, dec);
                const symDot = (mRole === 'pos' && !mem.isPending) ? '●' : '◇';
                const protHtml = _getClusterRowProtTagsHtml(ui, bundle, mem, dec, isDark);
                const isActiveRow = activeRowKey ? (memKey === activeRowKey) : (activeRowT != null && rawT === activeRowT);
                const rowBrd = isActiveRow ? `1.5px solid ${memColor}` : `1px solid ${memColor}88`;
                const rowBg = isActiveRow ? (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.04)') : cardBg;
                const freePoolLots = isPoolRow ? getPoolFreeFor(poolMt) : 0;
                const poolAddHtml = (isPoolRow && freePoolLots > 1e-6)
                    ? `<button type="button" class="tv-cp-pooladd" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" title="Add extra open lots to this pool (+${freePoolLots} free)" style="height:16px;padding:0 5px;border:1px solid rgba(124,58,237,0.48);border-radius:3px;background:rgba(124,58,237,0.12);color:#7c3aed;font-size:9.5px;font-weight:800;cursor:pointer;flex-shrink:0;">+${Number.isInteger(freePoolLots) ? freePoolLots : Number(freePoolLots.toFixed(4))}</button>`
                    : '';
                const poolManageHtml = isPoolRow
                    ? `<button type="button" class="tv-cp-poolmanage" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" title="Open Pool Manager (Split / Pin / Stealth)" style="height:16px;padding:0 5px;border:1px solid ${memColor}66;border-radius:3px;background:${memColor}14;color:${memColor};font-size:9.5px;font-weight:800;cursor:pointer;flex-shrink:0;">Manage</button>`
                    : '';
                const inlineTagHtml = protHtml
                    ? `<span class="tv-cp-prot-inline" style="display:inline-flex;align-items:center;gap:3px;flex-wrap:nowrap;flex-shrink:0;">${protHtml}</span>`
                    : '';
                const isConfirmingRow = pendingRowKey && pendingRowKey === memKey;
                const rowVerb = isPoolRow ? 'Delete' : (mRole === 'pos' ? (mem.isPending || (!bundle.hasMixedRoles && bundle.isPending) ? 'Cancel' : 'Close') : 'Clear');
                const _oui = window.TVOrderUI;
                const _icoTrash = (_oui && _oui.ICONS && _oui.ICONS.trash) || '&#10005;';
                const _icoUndo = (_oui && _oui.ICONS && _oui.ICONS.undo) || '&#8617;';
                const rightActionHtml = isConfirmingRow
                    ? `<button type="button" class="tv-cp-x" style="visibility:hidden;width:22px;height:100%;border:none;flex-shrink:0;" aria-hidden="true" tabindex="-1"></button>
                    <span class="tv-cp-row-confirm" style="position:absolute;right:0;top:0;bottom:0;z-index:2;display:inline-flex;align-items:stretch;gap:0;padding:0;background:${cardBg};box-shadow:-10px 0 12px ${cardBg};">
                        <button type="button" class="tv-cp-row-yes" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" title="Confirm ${rowVerb} ${shortT}" style="height:100%;padding:0 7px;border:none;border-left:1px solid ${hairCol};border-radius:0;background:rgba(242,54,69,0.08);color:#f23645;font-size:10px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:3px;">${_icoTrash}<span>${rowVerb}</span></button>
                        <button type="button" class="tv-cp-row-no" data-safe-default="1" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" title="Revert (keep order)" style="height:100%;min-width:24px;padding:0 6px;border:none;border-left:1px solid ${hairCol};border-radius:0;background:${isDark ? 'rgba(255,255,255,0.10)' : 'rgba(19,23,34,0.06)'};color:${textCol};font-size:10px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;">${_icoUndo}</button>
                    </span>`
                    : `<button type="button" class="tv-cp-x" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" title="${rowVerb} ${shortT}" style="width:22px;height:100%;border:none;border-left:1px solid ${hairCol};border-radius:0;background:transparent;color:#f23645;font-size:10.5px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">${_icoTrash}</button>`;
                return `
                    <div class="tv-cp-row" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" style="position:relative;height:24px;min-height:24px;flex-shrink:0;display:flex;align-items:stretch;border:${rowBrd};border-radius:4px;background:${rowBg};overflow:hidden;">
                        <div role="button" tabindex="0" class="tv-cp-sel" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" style="flex:1 1 auto;min-width:0;display:flex;align-items:stretch;padding:0;border:none;background:transparent;color:${textCol};font-size:11px;cursor:pointer;text-align:left;white-space:nowrap;outline:none;">
                            <span style="padding:0 5px;background:${memColor};color:#fff;font-weight:700;font-variant-numeric:tabular-nums;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">${mLots}</span>
                            <span style="flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:5px;padding-left:6px;white-space:nowrap;overflow:hidden;">
                                <span style="font-size:9px;color:${memColor};line-height:1;flex-shrink:0;">${symDot}</span>
                                <span style="font-weight:${isActiveRow ? 800 : 700};font-variant-numeric:tabular-nums;flex-shrink:0;${isPoolRow ? `color:${memColor};` : ''}">${shortT}</span>
                                <span class="tv-cp-sub" style="color:${mutedCol};font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0;">${meta.sub}</span>
                                ${inlineTagHtml}
                                ${poolAddHtml}
                                ${poolManageHtml}
                                <span class="tv-cp-val" style="margin-left:auto;padding-left:6px;padding-right:5px;font-weight:700;color:${meta.valCol};font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0;">${meta.val}</span>
                            </span>
                        </div>
                        ${rightActionHtml}
                    </div>
                `;
            }).join('')
            : `<div style="padding:10px 8px;text-align:center;font-size:11px;color:${mutedCol};">No matching orders</div>`;

        const posRoleCnt = bundle.roleCounts ? Number(bundle.roleCounts.pos || 0) : 0;
        const exitRoleCnt = bundle.roleCounts ? Number((bundle.roleCounts.tp || 0) + (bundle.roleCounts.sl || 0) + (bundle.roleCounts.dyn || 0)) : 0;
        const hasSplitRoleMenu = Boolean(bundle.hasMixedRoles && posRoleCnt > 0 && exitRoleCnt > 0);
        const closeVerb = bundle.hasMixedRoles
            ? (posRoleCnt > 0 ? 'Close/Clear' : 'Clear')
            : (bundle.role === 'pos' ? (curFilter === 'pending' || actionBundle.isPending ? 'Cancel' : 'Close') : 'Clear');
        const scopeSuffix = pnlFilter === 'win' ? ' Win' : (pnlFilter === 'loss' ? ' Loss' : (curFilter === 'buy' ? ' Buy' : (curFilter === 'sell' ? ' Sell' : '')));
        const hasSubFilter = curFilter !== 'all' || pnlFilter !== 'all' || Boolean(searchQuery);
        const closeMainLabel = hasSubFilter
            ? `${closeVerb}${scopeSuffix} &#215;${actionBundle.count}`
            : `${closeVerb} &#215;${bundle.count}${(bundle.isMixed || canFilterPending || hasSplitRoleMenu) ? ' &#9662;' : ''}`;

        const closeMenuHtml = (bundle.isMixed || canFilterPending || hasSplitRoleMenu)
            ? `<div id="tv-cp-close-menu" style="display:none;flex-direction:column;gap:2px;position:absolute;right:0;top:100%;margin-top:2px;padding:3px;min-width:154px;background:${cardBg};border:1px solid ${hairCol};border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.22);z-index:10050;">
                ${hasSplitRoleMenu ? `<button type="button" class="tv-cp-close-scope" data-dir="pos" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:#2962ff;font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">Close Pos (${bundle.buyLots > 0 ? '+' : '-'}${bundle.totalLots} &#215;${posRoleCnt})</button>` : ''}
                ${hasSplitRoleMenu ? `<button type="button" class="tv-cp-close-scope" data-dir="exits" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:#f97316;font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">Clear Exits (&#215;${exitRoleCnt})</button>` : ''}
                <button type="button" class="tv-cp-close-scope" data-dir="all" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:${textCol};font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">${(bundle.hasMixedTypes || hasSplitRoleMenu) ? 'Close Pos &amp; Exits' : `${closeVerb} All`} (&#215;${bundle.count})</button>
                ${bundle.buyCount > 0 && !hasSplitRoleMenu ? `<button type="button" class="tv-cp-close-scope" data-dir="buy" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:#2962ff;font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">${closeVerb} Buy (+${bundle.buyLots} &#215;${bundle.buyCount})</button>` : ''}
                ${bundle.sellCount > 0 && !hasSplitRoleMenu ? `<button type="button" class="tv-cp-close-scope" data-dir="sell" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:#f23645;font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">${closeVerb} Sell (-${bundle.sellLots} &#215;${bundle.sellCount})</button>` : ''}
                ${canFilterPending ? `<button type="button" class="tv-cp-close-scope" data-dir="pending" style="height:20px;padding:0 6px;border:none;border-radius:3px;background:transparent;color:#6366f1;font-size:10.5px;font-weight:700;text-align:left;cursor:pointer;">Cancel Pend (&#215;${bundle.pendingCount})</button>` : ''}
            </div>`
            : '';

        const isHybridNow = Boolean(window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(ui?.currentSymbol));
        const mergeTpMembers = isHybridNow ? filteredMembers.filter(m => m && _getMemberRole(bundle, m) === 'tp' && m.data && m.data.pos) : [];
        const mergeSlMembers = isHybridNow ? filteredMembers.filter(m => m && _getMemberRole(bundle, m) === 'sl' && m.data && m.data.pos) : [];
        const mergeRole = mergeTpMembers.length >= 2 ? 'tp' : (mergeSlMembers.length >= 2 ? 'sl' : null);
        const mergeMembers = mergeRole === 'tp' ? mergeTpMembers : (mergeRole === 'sl' ? mergeSlMembers : []);
        const showMergeBtn = Boolean(isHybridNow && mergeRole && mergeMembers.length >= 2);
        const singleToPoolMember = (!showMergeBtn && isHybridNow)
            ? (mergeTpMembers.length === 1 && !mergeTpMembers[0].data.isMergedTargetEntry ? { member: mergeTpMembers[0], role: 'tp' }
                : (mergeSlMembers.length === 1 && !mergeSlMembers[0].data.isMergedTargetEntry ? { member: mergeSlMembers[0], role: 'sl' } : null))
            : null;
        const mergeBtnHtml = showMergeBtn
            ? `<button id="tv-cp-merge" type="button" title="Merge ${mergeMembers.length} ${mergeRole.toUpperCase()} targets into one exit order" style="height:18px;padding:0 5px;border:1px solid #7c3aed66;border-radius:3px;background:rgba(124,58,237,0.12);color:#7c3aed;font-size:10px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;">Merge ${mergeMembers.length} ${mergeRole.toUpperCase()}</button>`
            : (singleToPoolMember
                ? `<button id="tv-cp-pool-one" type="button" title="Convert ${singleToPoolMember.role.toUpperCase()} target into Hybrid Exit Pool" style="height:18px;padding:0 5px;border:1px solid #7c3aed66;border-radius:3px;background:rgba(124,58,237,0.12);color:#7c3aed;font-size:10px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;">To Pool</button>`
                : '');
        const posSeedMembers = (bundle.members || []).filter(m => m && _getMemberRole(bundle, m) === 'pos' && !(m.data && m.data.isMergedTargetEntry));
        const canBatchSeedTargets = Boolean(!bundle.isMixed && !bundle.isUniversal && posSeedMembers.length >= 2 && !bundle.hasMixedTypes && (bundle.role === 'pos' || bundle.role === 'ord' || posSeedMembers.length >= 2));
        const hybridPoolArmSum = (isHybridNow && !canBatchSeedTargets && window.TradingEngine?.getExitPoolSummary)
            ? window.TradingEngine.getExitPoolSummary(cSym)
            : null;
        const armFreeTp = Number(hybridPoolArmSum?.tp?.remainingFreeLots || 0);
        const armFreeSl = Number(hybridPoolArmSum?.sl?.remainingFreeLots || 0);
        const batchSeedHtml = canBatchSeedTargets
            ? `<div id="tv-cp-seedbar" style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding:2px 3px 3px;border-bottom:1px solid ${hairCol};font-size:10px;">
                <span style="color:${mutedCol};font-weight:700;white-space:nowrap;">Set ${posSeedMembers.length} Pos (or drag P):</span>
                <span style="display:inline-flex;align-items:center;gap:4px;">
                    <button type="button" class="tv-cp-seed-btn" data-seed="sl" style="height:18px;padding:0 6px;border:1px solid #f9731655;border-radius:3px;background:rgba(249,115,22,0.10);color:#f97316;font-size:10px;font-weight:800;cursor:pointer;">+SL</button>
                    <button type="button" class="tv-cp-seed-btn" data-seed="tp" style="height:18px;padding:0 6px;border:1px solid #08998155;border-radius:3px;background:rgba(8,153,129,0.10);color:#089981;font-size:10px;font-weight:800;cursor:pointer;">+TP</button>
                    <button type="button" class="tv-cp-seed-btn" data-seed="dyn_sl" style="height:18px;padding:0 6px;border:1px solid #8b5cf655;border-radius:3px;background:rgba(139,92,246,0.10);color:#8b5cf6;font-size:10px;font-weight:800;cursor:pointer;">&#9889; +Dyn</button>
                </span>
            </div>`
            : ((armFreeTp > 1e-6 || armFreeSl > 1e-6)
                ? `<div id="tv-cp-armbar" style="display:flex;align-items:center;justify-content:space-between;gap:5px;padding:2px 3px 3px;border-bottom:1px solid ${hairCol};font-size:10px;">
                    <span style="color:${mutedCol};font-weight:700;white-space:nowrap;">Free Pool Slots:</span>
                    <span style="display:inline-flex;align-items:center;gap:4px;">
                        ${armFreeTp > 1e-6 ? `<button type="button" class="tv-cp-arm-free" data-role="tp" data-lots="${armFreeTp}" title="Click then click/tap chart price to add Pool TP (${armFreeTp})" style="height:18px;padding:0 6px;border:1px solid #08998155;border-radius:3px;background:rgba(8,153,129,0.10);color:#089981;font-size:10px;font-weight:800;cursor:pointer;">+TP &#183; ${Number.isInteger(armFreeTp) ? armFreeTp : Number(armFreeTp.toFixed(4))}</button>` : ''}
                        ${armFreeSl > 1e-6 ? `<button type="button" class="tv-cp-arm-free" data-role="sl" data-lots="${armFreeSl}" title="Click then click/tap chart price to add Pool SL (${armFreeSl})" style="height:18px;padding:0 6px;border:1px solid #f9731655;border-radius:3px;background:rgba(249,115,22,0.10);color:#f97316;font-size:10px;font-weight:800;cursor:pointer;">+SL &#183; ${Number.isInteger(armFreeSl) ? armFreeSl : Number(armFreeSl.toFixed(4))}</button>` : ''}
                    </span>
                </div>`
                : '');

        const prevLeft = (ui._clusterPickerLockPos && Number.isFinite(ui._clusterPickerLockPos.left)) ? ui._clusterPickerLockPos.left : -9999;
        const prevTop = (ui._clusterPickerLockPos && Number.isFinite(ui._clusterPickerLockPos.top)) ? ui._clusterPickerLockPos.top : -9999;
        picker.style.cssText = `
            position: fixed;
            left: ${prevLeft}px;
            top: ${prevTop}px;
            width: max-content;
            min-width: 248px;
            max-width: min(540px, calc(100vw - 16px));
            box-sizing: border-box;
            z-index: 10046;
            display: flex;
            flex-direction: column;
            gap: 3px;
            padding: 4px;
            background: ${wrapBg};
            border: 1px solid ${accent};
            border-radius: 5px;
            box-shadow: ${isDark ? '0 4px 16px rgba(0,0,0,0.48)' : '0 3px 12px rgba(19,23,34,0.14)'};
            color: ${textCol};
            font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
            backdrop-filter: blur(8px);
        `;
        picker.innerHTML = `
            <div id="tv-cp-hdr" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:1px 3px 3px;border-bottom:1px solid ${hairCol};font-size:10.5px;flex-wrap:wrap;">
                ${leftHeaderHtml}
                <span id="tv-cp-footer" style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;margin-left:auto;">
                    ${mergeBtnHtml}
                    <button id="tv-cp-fanout" type="button" style="height:18px;padding:0 5px;border:1px solid ${accent}55;border-radius:3px;background:transparent;color:${accent};font-size:10px;font-weight:700;cursor:pointer;display:${(bundle.isUniversal || bundle.count < 2) ? 'none' : 'inline-flex'};align-items:center;">Fan Out</button>
                    <span id="tv-cp-close-wrap" style="position:relative;display:inline-flex;">
                        <button id="tv-cp-closeall" type="button" ${actionBundle.count === 0 ? 'disabled' : ''} style="height:18px;padding:0 5px;border:1px solid rgba(242,54,69,0.45);border-radius:3px;background:rgba(242,54,69,0.08);color:#f23645;font-size:10px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:3px;opacity:${actionBundle.count === 0 ? 0.45 : 1};">${(window.TVOrderUI && window.TVOrderUI.ICONS.trash) || ''}<span>${closeMainLabel}</span></button>
                        ${closeMenuHtml}
                    </span>
                    <button id="tv-cp-dismiss" type="button" title="Close popup (Esc)" aria-label="Close popup" style="width:18px;height:18px;padding:0;border:none;border-radius:3px;background:transparent;color:${mutedCol};font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;">${(window.TVOrderUI && window.TVOrderUI.ICONS.close) || '&#10005;'}</button>
                </span>
            </div>
            ${batchSeedHtml}
            ${extraBarHtml}
            <div id="tv-cp-list" style="display:flex;flex-direction:column;gap:3px;max-height:224px;overflow-y:auto;overscroll-behavior:contain;">${rowsHtml}</div>
        `;
        const cpList = picker.querySelector('#tv-cp-list');
        if (cpList) {
            if (prevScrollTop > 0) cpList.scrollTop = prevScrollTop;
            cpList.onwheel = (ev) => { if (ev) ev.stopPropagation(); };
        }
        if (searchFocused) {
            const sIn = picker.querySelector('#tv-cp-search');
            if (sIn) {
                sIn.focus();
                const len = sIn.value.length;
                try { sIn.setSelectionRange(len, len); } catch (_) {}
            }
        }

        const showInlineFooterConfirm = (subB, scopeDir = 'all') => {
            const footer = picker.querySelector('#tv-cp-footer');
            const cm = picker.querySelector('#tv-cp-close-menu');
            if (cm) cm.style.display = 'none';
            if (!footer || !subB) return;
            const prevHtml = footer.innerHTML;
            footer._tvConfirmOpenedAt = Date.now();
            const dirLbl = scopeDir === 'buy' ? ' Buy' : (scopeDir === 'sell' ? ' Sell' : (scopeDir === 'pending' ? ' Pend' : ''));
            const pnlLbl = scopeSuffix && !dirLbl ? scopeSuffix : '';
            const actionPrefix = scopeDir === 'pos' ? 'Close Pos' : (scopeDir === 'exits' ? 'Clear Exits' : `${closeVerb}${dirLbl || pnlLbl}`);
            const promptLbl = `${actionPrefix} &#215;${subB.count}?`;
            const _ouiF = window.TVOrderUI;
            const _fTrash = (_ouiF && _ouiF.ICONS && _ouiF.ICONS.trash) || '';
            const _fUndo = (_ouiF && _ouiF.ICONS && _ouiF.ICONS.undo) || 'Cancel';
            footer.innerHTML = `
                <span style="font-size:10px;font-weight:800;color:#f23645;white-space:nowrap;">${promptLbl}</span>
                <button id="tv-cp-confirm-go" type="button" title="Confirm ${promptLbl}" style="height:18px;padding:0 6px;border:1px solid rgba(242,54,69,0.45);border-radius:3px;background:rgba(242,54,69,0.08);color:#f23645;font-size:10px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:3px;">${_fTrash}<span>Confirm</span></button>
                <button id="tv-cp-confirm-cancel" type="button" data-safe-default="1" title="Cancel (keep orders)" style="height:18px;padding:0 6px;border:1px solid ${hairCol};border-radius:3px;background:${isDark ? 'rgba(255,255,255,0.10)' : 'rgba(19,23,34,0.06)'};color:${textCol};font-size:10px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;">${_fUndo}</button>
            `;
            const btnNo = footer.querySelector('#tv-cp-confirm-cancel');
            const btnGo = footer.querySelector('#tv-cp-confirm-go');
            if (btnNo) {
                btnNo.onclick = () => {
                    footer._tvConfirmOpenedAt = 0;
                    footer.innerHTML = prevHtml;
                    bindFooterControls();
                };
            }
            if (btnGo) {
                btnGo.onclick = async () => {
                    if ((Date.now() - Number(footer._tvConfirmOpenedAt || 0)) < 500) return;
                    btnGo.disabled = true;
                    if (btnNo) btnNo.disabled = true;
                    btnGo.textContent = (!bundle.hasMixedRoles && bundle.role === 'pos') ? 'Closing…' : 'Clearing…';
                    await _executePickerBatchCloseOrClear(ui, subB, docRef);
                    dismissClusterAndHover(ui, docRef);
                };
            }
        };

        const bindFooterControls = () => {
            const cw = picker.querySelector('#tv-cp-close-wrap');
            const cm = picker.querySelector('#tv-cp-close-menu');
            if (cw && cm) {
                cw.onmouseenter = () => { cm.style.display = 'flex'; };
                cw.onmouseleave = () => { cm.style.display = 'none'; };
                cm.querySelectorAll('.tv-cp-close-scope').forEach((sb) => {
                    sb.onmouseenter = () => { sb.style.background = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(19,23,34,0.05)'; };
                    sb.onmouseleave = () => { sb.style.background = 'transparent'; };
                    sb.onclick = () => {
                        const dir = sb.getAttribute('data-dir') || 'all';
                        const subB = subsetClusterBundle(bundle, dir, ui) || bundle;
                        showInlineFooterConfirm(subB, dir);
                    };
                });
            }
            const bMerge = picker.querySelector('#tv-cp-merge');
            if (bMerge && showMergeBtn) {
                bMerge.onclick = () => {
                    const hasPools = mergeMembers.some(m => m && m.data && m.data.isMergedTargetEntry && m.data.mergedTarget);
                    const candidates = mergeMembers.map((m, idx) => {
                        if (m && m.data && m.data.isMergedTargetEntry && m.data.mergedTarget) {
                            const mt = m.data.mergedTarget;
                            return {
                                isPool: true,
                                poolId: mt.id,
                                ticket: mt.id,
                                label: mt.isPoolExit ? `POOL · ${mt.lots}` : `MT ×${(mt.tickets || []).length}`,
                                lots: Number(mt.lots || 0),
                                openPrice: 0,
                                targetPrice: Number(mt.price || 0),
                                dynSl: mergeRole === 'sl' ? (mt.dynSl || null) : null,
                                isTriggerTicket: idx === 0
                            };
                        }
                        return {
                            pos: m.data.pos,
                            ticket: m.data.pos.ticket,
                            lots: Number(m.data.pos.lots || 0),
                            targetPrice: Number(mergeRole === 'tp' ? (m.data.pos.tp || m.price || 0) : (m.data.pos.sl || m.price || 0)),
                            isTriggerTicket: idx === 0
                        };
                    }).filter(c => c.targetPrice > 0);
                    hideDesktopClusterPicker(ui);
                    if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.openHybridMergePrompt === 'function') {
                        window.TVDraftOrderModes.openHybridMergePrompt(ui, {
                            role: mergeRole,
                            candidates,
                            hasPoolCandidates: hasPools,
                            symbol: ui.currentSymbol,
                            anchorRect: { ...curPillRect, isLeft: Boolean(bundle && bundle.isLeftSide) }
                        });
                    }
                };
            }
            const bPoolOne = picker.querySelector('#tv-cp-pool-one');
            if (bPoolOne && singleToPoolMember) {
                bPoolOne.onclick = async () => {
                    const p0 = singleToPoolMember.member.data.pos;
                    hideDesktopClusterPicker(ui);
                    const res = await window.TradingEngine?.convertToPoolExit?.({
                        symbol: p0.symbol || ui?.currentSymbol,
                        role: singleToPoolMember.role,
                        ticket: p0.ticket,
                        accountId: p0.account_id || null
                    });
                    if (res && res.success === false) {
                        window.FyersAPI?.showToast?.(res.error || 'Could not convert to Pool Exit', 'error');
                    } else {
                        ui?.syncNativeChartLines?.();
                        requestAnimationFrame?.(() => redrawVisibleOrderLines());
                    }
                };
            }
            const bFan = picker.querySelector('#tv-cp-fanout');
            if (bFan) {
                bFan.onclick = () => {
                    ui._tvExpandedClusterKey = bundle.key;
                    ui._activeClusterSelection = null;
                    hideDesktopClusterPicker(ui);
                    if (typeof ui._applyChartHoverState === 'function' && ui._hoveredOrderTicket != null) {
                        ui._applyChartHoverState(null, null, docRef, null);
                    }
                    layoutOverlappingChartLines(ui);
                    refreshOrderGroupHighlight(ui, docRef);
                };
            }
            const bCloseAll = picker.querySelector('#tv-cp-closeall');
            if (bCloseAll) {
                bCloseAll.onclick = () => {
                    showInlineFooterConfirm(actionBundle, curFilter);
                };
            }
            const bDismiss = picker.querySelector('#tv-cp-dismiss');
            if (bDismiss) {
                bDismiss.onclick = () => dismissClusterAndHover(ui, docRef);
            }
        };
        bindFooterControls();
        picker.querySelectorAll('.tv-cp-seed-btn').forEach((sb) => {
            sb.onclick = () => {
                const field = sb.getAttribute('data-seed');
                const seedBundle = posSeedMembers.length >= 2 && posSeedMembers.length < (bundle.members || []).length
                    ? { ...bundle, role: 'pos', hasMixedRoles: false, count: posSeedMembers.length, members: posSeedMembers }
                    : bundle;
                triggerSeedClusterTarget(ui, seedBundle, field);
            };
        });
        picker.querySelectorAll('.tv-cp-arm-free').forEach((ab) => {
            ab.onclick = () => {
                const role = ab.getAttribute('data-role') === 'sl' ? 'sl' : 'tp';
                const lots = Number(ab.getAttribute('data-lots') || 0);
                ui._armedQuickPlace = { role, lots, symbol: cSym };
                dismissClusterAndHover(ui, docRef);
                window.FyersAPI?.showToast?.(`Hover/click or tap empty chart price to set Pool ${role.toUpperCase()} (${lots})`, 'info');
            };
        });
        picker.querySelectorAll('.tv-cp-tab').forEach((tb) => {
            tb.onclick = () => {
                const nextFilter = tb.getAttribute('data-filter') || 'all';
                ui._clusterSideFilter = nextFilter;
                ui._isPointerInClusterPicker = true;
                picker._tvPendingRowCloseKey = null;
                picker._tvActiveRowT = null;
                if (ui._activeClusterSelection || ui._hoveredOrderTicket != null) {
                    ui._activeClusterSelection = null;
                    if (typeof ui._applyChartHoverState === 'function') ui._applyChartHoverState(null, null, docRef, null);
                }
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, null, picker._tvAnchorRect || anchorRectOverride);
            };
        });
        picker.querySelectorAll('.tv-cp-pnl-tab').forEach((ptb) => {
            ptb.onclick = () => {
                const k = ptb.getAttribute('data-pnl') || 'all';
                ui._clusterPnlFilter = ui._clusterPnlFilter === k ? 'all' : k;
                ui._isPointerInClusterPicker = true;
                picker._tvPendingRowCloseKey = null;
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, picker._tvActiveRowT ?? activeTicketOverride, picker._tvAnchorRect || anchorRectOverride);
            };
        });
        const sortBtn = picker.querySelector('#tv-cp-sort');
        if (sortBtn) {
            sortBtn.onclick = () => {
                ui._clusterSortMode = ui._clusterSortMode === 'default' ? 'pnl_desc' : (ui._clusterSortMode === 'pnl_desc' ? 'pnl_asc' : 'default');
                ui._isPointerInClusterPicker = true;
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, picker._tvActiveRowT ?? activeTicketOverride, picker._tvAnchorRect || anchorRectOverride);
            };
        }
        const searchIn = picker.querySelector('#tv-cp-search');
        if (searchIn) {
            searchIn.oninput = () => {
                ui._clusterSearchText = searchIn.value || '';
                ui._isPointerInClusterPicker = true;
                picker._tvPendingRowCloseKey = null;
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, picker._tvActiveRowT ?? activeTicketOverride, picker._tvAnchorRect || anchorRectOverride);
            };
            searchIn.onkeydown = (ev) => { if (ev) ev.stopPropagation(); };
        }

        const avoidRects = _collectVisibleOrderAvoidRects(ui, docRef, originLeft, originTop, bundle, curPillRect);
        const hitsAnyAvoidRect = (l, t, w, h) => avoidRects.some(ar => !(l + w <= ar.left - 4 || l >= ar.right + 4 || t + h <= ar.top - 2 || t >= ar.bottom + 2));
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        let left;
        let top;
        if (ui._clusterPickerLockPos && (bundle && (bundle.isUniversal || bundle.isCandleGroup || ui._isPointerInClusterPicker || ui._activeClusterSelection))) {
            const pR = picker.getBoundingClientRect();
            const curPw = (pR && pR.width > 0) ? Math.round(pR.width) : (picker.offsetWidth || 260);
            const curPh = (pR && pR.height > 0) ? Math.round(pR.height) : (picker.offsetHeight || 140);
            left = Math.max(8, Math.min(vw - curPw - 8, ui._clusterPickerLockPos.left));
            top = Math.max(8, Math.min(vh - curPh - 12, ui._clusterPickerLockPos.top));
        } else {
            const pos = _computeClusterPickerPosition(picker, bundle, curPillRect, avoidRects);
            left = pos.left;
            top = pos.top;
            ui._clusterPickerLockPos = (bundle && (bundle.isUniversal || bundle.isCandleGroup || ui._isPointerInClusterPicker || ui._activeClusterSelection))
                ? { left: Math.round(left), top: Math.round(top) }
                : null;
        }
        picker.style.left = `${Math.round(left)}px`;
        picker.style.top = `${Math.round(top)}px`;
        if (docRef) _syncSafeZoneDockOverlap(docRef, null, null);

        const clearRowHoverPreview = ({ keepHybridPopover = false } = {}) => {
            if (picker._tvClearPreviewTimer) {
                clearTimeout(picker._tvClearPreviewTimer);
                picker._tvClearPreviewTimer = null;
            }
            if (ui._poolRowHoverDwellTimer) {
                clearTimeout(ui._poolRowHoverDwellTimer);
                ui._poolRowHoverDwellTimer = null;
            }
            if (ui._poolCloseHoverTimer) {
                clearTimeout(ui._poolCloseHoverTimer);
                ui._poolCloseHoverTimer = null;
            }
            if (!keepHybridPopover) {
                const hmOpen = document.getElementById('tv-hybrid-merge-popover');
                if (hmOpen && hmOpen.style.display !== 'none' && !hmOpen._tvExplicitOpen && hmOpen._tvFromClusterKey && !ui._isPointerInHybridMergePopover) {
                    window.TVDraftOrderModes?.hideHybridMergePopover?.(ui, { preserveClusterReturn: true });
                }
            }
            if (!ui._activeClusterSelection && ui._hoveredOrderTicket == null) return;
            ui._activeClusterSelection = null;
            picker._tvActiveRowT = null;
            const preservedAnchor = picker._tvLaunchRect || picker._tvAnchorRect || effectiveAnchor || (bundle.isCandleGroup ? _getClusterViewportAnchorRect(ui, picker) : null);
            if (typeof ui._applyChartHoverState === 'function') ui._applyChartHoverState(null, null, docRef, null);
            syncClusterSideRail(ui, docRef);
            renderDesktopClusterPicker(ui, bundle, adapter, docRef, null, preservedAnchor);
        };

        ['#tv-cp-hdr', '#tv-cp-subbar'].forEach((sel) => {
            const area = picker.querySelector(sel);
            if (!area) return;
            area.onmouseenter = () => {
                ui._isPointerInClusterPicker = true;
                clearRowHoverPreview();
            };
        });
        if (cpList) {
            cpList.onmouseleave = (ev) => {
                const rel = ev && ev.relatedTarget;
                if (rel && rel.closest && rel.closest('#tv-hybrid-merge-popover')) return;
                if (rel && picker.contains(rel) && !(rel.closest && rel.closest('.tv-cp-row'))) {
                    clearRowHoverPreview({ keepHybridPopover: true });
                }
            };
        }

        const openPoolManagerFromClusterRow = (mem, rowEl, { explicit = false, keepClusterPicker = true } = {}) => {
            if (!mem || !mem.data || !mem.data.mergedTarget) return;
            if (!(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.openHybridManageMergedTarget === 'function')) return;
            if (ui._poolCloseHoverTimer) {
                clearTimeout(ui._poolCloseHoverTimer);
                ui._poolCloseHoverTimer = null;
            }
            const mKey = _getMemberKey(bundle, mem);
            saveClusterReturnSnapshot(ui, picker, bundle, adapter, docRef, mKey);
            const pkBox = picker.getBoundingClientRect ? picker.getBoundingClientRect() : null;
            const rowBox = rowEl && rowEl.getBoundingClientRect ? rowEl.getBoundingClientRect() : null;
            const ancRect = keepClusterPicker ? (rowBox || pkBox) : (pkBox || rowBox);
            if (ancRect) ancRect.isLeft = Boolean(bundle && bundle.isLeftSide);
            window.TVDraftOrderModes.openHybridManageMergedTarget(ui, mem.data.mergedTarget, ancRect, {
                explicit,
                keepClusterPicker,
                fromClusterKey: String(bundle.key),
                returnLabel: `×${bundle.count}`,
                clusterRect: pkBox
            });
        };

        const activateMember = (mem, { openEditor = false, rowEl = null } = {}) => {
            if (picker._tvClearPreviewTimer) {
                clearTimeout(picker._tvClearPreviewTimer);
                picker._tvClearPreviewTimer = null;
            }
            if (ui._poolRowHoverDwellTimer) {
                clearTimeout(ui._poolRowHoverDwellTimer);
                ui._poolRowHoverDwellTimer = null;
            }
            if (ui._poolCloseHoverTimer) {
                clearTimeout(ui._poolCloseHoverTimer);
                ui._poolCloseHoverTimer = null;
            }
            if (!mem || !mem.data) return;
            const r = _getMemberRole(bundle, mem);
            const mKey = _getMemberKey(bundle, mem);
            const isPoolMem = Boolean(mem.data.isMergedTargetEntry && mem.data.mergedTarget);
            ui._activeClusterSelection = { bundle, selectedTicket: mem.ticket, selectedRole: r, selectedMemberKey: mKey };
            if (!ui._clusterPickerLockPos) {
                ui._clusterPickerLockPos = { left: Math.round(left), top: Math.round(top) };
            }
            const targetAd = r === 'tp' ? mem.data.tpLine : (r === 'sl' ? mem.data.slLine : (r === 'dyn' ? mem.data.dynSlLine : (mem.entryAdapter || mem.adapter)));
            if (String(ui._hoveredOrderTicket || '') !== String(mem.ticket) || ui._hoveredLineAdapter !== targetAd) {
                if (typeof ui._applyChartHoverState === 'function') {
                    ui._applyChartHoverState(mem.ticket, null, docRef, targetAd || mem.entryAdapter || mem.adapter);
                }
                syncClusterSideRail(ui, docRef);
            } else {
                refreshOrderGroupHighlight(ui, docRef);
            }
            if (openEditor) {
                const pkBoxNow = picker.getBoundingClientRect ? picker.getBoundingClientRect() : null;
                const rowBoxNow = rowEl && rowEl.getBoundingClientRect ? rowEl.getBoundingClientRect() : null;
                const pkAnchorNow = (rowBoxNow || pkBoxNow || curPillRect) ? { ...(rowBoxNow || pkBoxNow || curPillRect), isLeft: Boolean(bundle && bundle.isLeftSide) } : null;
                saveClusterReturnSnapshot(ui, picker, bundle, adapter, docRef, mKey);
                ui._reopenClusterAfterEdit = { key: bundle.key, role: r, ticket: String(mem.ticket) };
                ui._isPointerInClusterPicker = false;
                ui._activeClusterSelection = null;
                ui._clusterPickerLockPos = null;
                if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                hideDesktopClusterPicker(ui);
                if (isPoolMem) {
                    if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.openHybridManageMergedTarget === 'function') {
                        window.TVDraftOrderModes.openHybridManageMergedTarget(ui, mem.data.mergedTarget, pkAnchorNow, {
                            explicit: true,
                            keepClusterPicker: false,
                            fromClusterKey: String(bundle.key),
                            returnLabel: `×${bundle.count}`,
                            clusterRect: pkBoxNow
                        });
                    } else if (typeof ui._openTargetPriceEditor === 'function') {
                        ui._openTargetPriceEditor(mem.data, mem.data.pos, r === 'sl' ? 'sl' : 'tp', r === 'tp' ? mem.data.tpLine : mem.data.slLine);
                    }
                } else if (mem.data.pos) {
                    if (r === 'tp' || r === 'sl' || r === 'dyn') ui._openTargetPriceEditor(mem.data, mem.data.pos, r === 'dyn' ? 'dyn_sl' : r, r === 'tp' ? mem.data.tpLine : (r === 'sl' ? mem.data.slLine : mem.data.dynSlLine));
                    else ui._openProtectionModalSafe(mem.data.pos, mem.data, mem.data.posLine);
                } else if (mem.data.ord) {
                    if (r === 'tp' || r === 'sl' || r === 'dyn') ui._openPendingTargetPriceEditor(mem.data, mem.data.ord, r === 'dyn' ? 'dyn_sl' : r, r === 'tp' ? mem.data.tpLine : (r === 'sl' ? mem.data.slLine : mem.data.dynSlLine));
                    else ui.openPendingOrderInlineEditor(mem.data.ord, mem.data, mem.data.line, { force: true });
                }
            } else if (!isPoolMem) {
                const hmOpen = document.getElementById('tv-hybrid-merge-popover');
                if (hmOpen && hmOpen.style.display !== 'none' && !hmOpen._tvExplicitOpen && hmOpen._tvFromClusterKey && !ui._isPointerInHybridMergePopover) {
                    if (!ui._poolCloseHoverTimer) {
                        ui._poolCloseHoverTimer = setTimeout(() => {
                            ui._poolCloseHoverTimer = null;
                            const hmLater = document.getElementById('tv-hybrid-merge-popover');
                            const nonPoolHovered = Boolean(ui._isPointerInClusterPicker && picker && picker.querySelector && picker.querySelector('.tv-cp-row:hover'));
                            if (hmLater && hmLater.style.display !== 'none' && !hmLater._tvExplicitOpen && hmLater._tvFromClusterKey && !ui._isPointerInHybridMergePopover && !(hmLater.matches && hmLater.matches(':hover'))) {
                                if (nonPoolHovered || !isPointInHybridHoverZone(ui, ui._lastParentMouse?.clientX, ui._lastParentMouse?.clientY)) {
                                    window.TVDraftOrderModes?.hideHybridMergePopover?.(ui, { preserveClusterReturn: true });
                                }
                            }
                        }, 340);
                    }
                }
            }
        };

        picker.querySelectorAll('.tv-cp-row').forEach((rowWrap) => {
            rowWrap.onmouseenter = () => {
                ui._isPointerInClusterPicker = true;
                const mem = _findBundleMember(bundle, rowWrap.getAttribute('data-mkey'), rowWrap.getAttribute('data-ticket'), rowWrap.getAttribute('data-role'));
                if (mem) activateMember(mem, { openEditor: false, rowEl: rowWrap });
            };
            rowWrap.onmouseleave = (ev) => {
                const rel = ev && ev.relatedTarget;
                if (rel && rel.closest && rel.closest('#tv-hybrid-merge-popover')) return;
                if (rel && rel.closest && rel.closest('.tv-cp-row')) return;
                const hmOpenNow = document.getElementById('tv-hybrid-merge-popover');
                const hmDelay = (hmOpenNow && hmOpenNow.style.display !== 'none' && !hmOpenNow._tvExplicitOpen && hmOpenNow._tvFromClusterKey) ? 340 : 55;
                if (picker._tvClearPreviewTimer) clearTimeout(picker._tvClearPreviewTimer);
                picker._tvClearPreviewTimer = setTimeout(() => {
                    picker._tvClearPreviewTimer = null;
                    if (ui._isPointerInHybridMergePopover) return;
                    const hmNowChk = document.getElementById('tv-hybrid-merge-popover');
                    if (hmNowChk && hmNowChk.style.display !== 'none' && isPointInHybridHoverZone(ui, ui._lastParentMouse?.clientX, ui._lastParentMouse?.clientY)) {
                        clearRowHoverPreview({ keepHybridPopover: true });
                        return;
                    }
                    if (picker.style.display !== 'none' && picker.matches(':hover') && !picker.querySelector('.tv-cp-row:hover')) {
                        clearRowHoverPreview({ keepHybridPopover: Boolean(hmNowChk && hmNowChk.style.display !== 'none') });
                    }
                }, hmDelay);
            };
        });

        picker.querySelectorAll('.tv-cp-pooladd').forEach((addBtn) => {
            addBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const mem = _findBundleMember(bundle, addBtn.getAttribute('data-mkey'), addBtn.getAttribute('data-ticket'), addBtn.getAttribute('data-role'));
                const mt = mem && mem.data && mem.data.mergedTarget;
                if (!mt) return;
                hideDesktopClusterPicker(ui);
                openInlinePoolAddConfirm(ui, mt, mem.adapter || (mt.role === 'sl' ? mem.data.slLine : mem.data.tpLine), mem.data);
            };
        });
        picker.querySelectorAll('.tv-cp-poolmanage').forEach((mgBtn) => {
            mgBtn.onmouseenter = () => {
                ui._isPointerInClusterPicker = true;
                if (ui._poolRowHoverDwellTimer) {
                    clearTimeout(ui._poolRowHoverDwellTimer);
                    ui._poolRowHoverDwellTimer = null;
                }
                const mem = _findBundleMember(bundle, mgBtn.getAttribute('data-mkey'), mgBtn.getAttribute('data-ticket'), mgBtn.getAttribute('data-role'));
                if (!mem) return;
                const rowEl = mgBtn.closest ? mgBtn.closest('.tv-cp-row') : null;
                openPoolManagerFromClusterRow(mem, rowEl, { explicit: false, keepClusterPicker: true });
            };
            mgBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const mem = _findBundleMember(bundle, mgBtn.getAttribute('data-mkey'), mgBtn.getAttribute('data-ticket'), mgBtn.getAttribute('data-role'));
                if (!mem) return;
                const rowEl = mgBtn.closest ? mgBtn.closest('.tv-cp-row') : null;
                ui._isPointerInClusterPicker = false;
                activateMember(mem, { openEditor: true, rowEl });
            };
        });
        picker.querySelectorAll('.tv-cp-sel').forEach((rowBtn) => {
            rowBtn.onclick = () => {
                const mem = _findBundleMember(bundle, rowBtn.getAttribute('data-mkey'), rowBtn.getAttribute('data-ticket'), rowBtn.getAttribute('data-role'));
                if (!mem) return;
                const rowEl = rowBtn.closest ? rowBtn.closest('.tv-cp-row') : rowBtn;
                ui._isPointerInClusterPicker = false;
                activateMember(mem, { openEditor: true, rowEl });
            };
            rowBtn.onkeydown = (ev) => {
                if (!ev || (ev.key !== 'Enter' && ev.key !== ' ')) return;
                ev.preventDefault();
                rowBtn.click();
            };
        });
        picker.querySelectorAll('.tv-cp-x').forEach((xBtn) => {
            xBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const mKey = String(xBtn.getAttribute('data-mkey') || '');
                const mem = _findBundleMember(bundle, mKey, xBtn.getAttribute('data-ticket'), xBtn.getAttribute('data-role'));
                picker._tvPendingRowCloseKey = mem ? _getMemberKey(bundle, mem) : mKey;
                picker._tvPendingRowCloseAt = Date.now();
                ui._isPointerInClusterPicker = true;
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, picker._tvActiveRowT ?? activeTicketOverride, picker._tvAnchorRect || anchorRectOverride);
            };
        });
        picker.querySelectorAll('.tv-cp-row-no').forEach((noBtn) => {
            noBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                picker._tvPendingRowCloseKey = null;
                picker._tvPendingRowCloseAt = 0;
                ui._isPointerInClusterPicker = true;
                renderDesktopClusterPicker(ui, bundle, adapter, docRef, picker._tvActiveRowT ?? activeTicketOverride, picker._tvAnchorRect || anchorRectOverride);
            };
        });
        picker.querySelectorAll('.tv-cp-row-yes').forEach((yesBtn) => {
            yesBtn.onclick = async (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                if ((Date.now() - Number(picker._tvPendingRowCloseAt || 0)) < 500) return;
                const mem = _findBundleMember(bundle, yesBtn.getAttribute('data-mkey'), yesBtn.getAttribute('data-ticket'), yesBtn.getAttribute('data-role'));
                yesBtn.disabled = true;
                yesBtn.textContent = '…';
                if (mem) await _executeSingleClusterMemberClose(ui, bundle, mem);
                picker._tvPendingRowCloseKey = null;
                const nextBundle = bundle.isUniversal
                    ? _buildUniversalAllOrdersBundle(ui)
                    : _refreshClusterBundleFromEntries(ui, bundle);
                if (!nextBundle || nextBundle.members.length === 0) {
                    dismissClusterAndHover(ui, docRef);
                    return;
                }
                ui._isPointerInClusterPicker = true;
                renderDesktopClusterPicker(ui, nextBundle, nextBundle.leaderAdapter || adapter, docRef, null, picker._tvAnchorRect || anchorRectOverride);
            };
        });
    }

    function refreshLiveTickValues(ui) {
        if (!ui || ui._mouseIsDownInChart || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return;
        const now = performance.now ? performance.now() : Date.now();
        if (ui._tvLastLiveTickRefreshAt && (now - ui._tvLastLiveTickRefreshAt) < 110) return;
        ui._tvLastLiveTickRefreshAt = now;

        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const entryMap = new Map(entries.map(([t, d]) => [String(t), d]));

        // 1. Live-update visible cluster picker header P&L and row values without rebuilding DOM
        const picker = document.getElementById('tv-cluster-picker');
        if (picker && picker.style.display !== 'none' && picker._tvBundle) {
            const refreshed = _refreshClusterBundleFromEntries(ui, picker._tvBundle);
            if (refreshed) {
                picker._tvBundle = refreshed;
                const liveF = _filterAndSortClusterMembers(ui, refreshed);
                const actionB = liveF.bundle || refreshed;
                picker._tvActionBundle = actionB;
                const sym = (refreshed.members[0] && refreshed.members[0].pos && refreshed.members[0].pos.symbol) || ui.currentSymbol;
                const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2;
                const cSymLive = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
                const headerSum = (actionB.hasMixedRoles || actionB.role === 'tp' || actionB.role === 'sl' || actionB.role === 'dyn')
                    ? (() => {
                        const tot = actionB.hasMixedRoles
                            ? sumClusterTargetPnl(ui, actionB, actionB.role)
                            : (ui._sumClusterTargetPnl ? ui._sumClusterTargetPnl(actionB, actionB.role) : 0);
                        return `${tot >= 0 ? '+' : '-'}${cSymLive}${Math.abs(tot).toFixed(2)}`;
                    })()
                    : (actionB.isPending ? `${actionB.count} Pending` : `${actionB.totalPnl >= 0 ? '+' : '-'}${cSymLive}${Math.abs(actionB.totalPnl).toFixed(2)}`);
                const sumEl = picker.querySelector('#tv-cp-sum');
                if (sumEl && sumEl.textContent !== headerSum) sumEl.textContent = headerSum;
                picker.querySelectorAll('.tv-cp-row').forEach((rEl) => {
                    const rt = String(rEl.getAttribute('data-ticket') || '');
                    const rmKey = rEl.getAttribute('data-mkey');
                    const rRole = rEl.getAttribute('data-role');
                    const mem = _findBundleMember(liveF, rmKey, rt, rRole) || liveF.members.find(x => String(x.ticket) === rt);
                    if (!mem) return;
                    const meta = _getClusterRoleMeta(ui, refreshed, mem, dec);
                    const valEl = rEl.querySelector('.tv-cp-val');
                    if (valEl) {
                        if (valEl.textContent !== meta.val) valEl.textContent = meta.val;
                        if (valEl.style.color !== meta.valCol) valEl.style.color = meta.valCol;
                    }
                });
            }
        }

        // 2. Live-update visible chart cluster pills & position card bodies on tick
        if (ui._tvClusterByKey && ui._tvClusterByKey.size > 0 && ui._getIsolateOrderTicket && ui._getIsolateOrderTicket() == null) {
            for (const [, b] of ui._tvClusterByKey.entries()) {
                if (!b || b.role !== 'pos' || b.isPending) continue;
                const liveB = _refreshClusterBundleFromEntries(ui, b);
                if (!liveB) continue;
                b.totalPnl = liveB.totalPnl;
                b.buyPnl = liveB.buyPnl;
                b.sellPnl = liveB.sellPnl;
                b.mixedMeta = liveB.mixedMeta;
                b.members = liveB.members;
                const leaderD = entryMap.get(String(liveB.leaderTicket));
                if (leaderD && leaderD.pos && leaderD.posLine && !leaderD.destroyed && typeof ui.applyPositionLineProperties === 'function') {
                    leaderD.posLine._tvMixedBuySell = liveB.mixedMeta;
                    ui.applyPositionLineProperties(leaderD.posLine, leaderD.pos, leaderD);
                }
            }
        } else if (ui._hoveredOrderTicket != null) {
            const hd = entryMap.get(String(ui._hoveredOrderTicket));
            if (hd && hd.pos && hd.posLine && !hd.destroyed && typeof ui.applyPositionLineProperties === 'function') {
                ui.applyPositionLineProperties(hd.posLine, hd.pos, hd);
            }
        } else {
            for (const [, d] of entries) {
                if (!d || d.destroyed || !d.pos || !d.posLine) continue;
                if (d.posLine._tvClusterHiddenPeer || (Number.isFinite(d.posLine._tvGroupOpacity) && d.posLine._tvGroupOpacity <= 0.01)) continue;
                if (typeof ui.applyPositionLineProperties === 'function') {
                    ui.applyPositionLineProperties(d.posLine, d.pos, d);
                }
            }
        }
        syncUniversalOrdersPill(ui);
    }

    function _scheduleSelfHealOrderLayout(ui) {
        if (!ui || typeof requestAnimationFrame !== 'function' || ui._tvSelfHealRaf) return;
        ui._tvSelfHealRaf = requestAnimationFrame(() => {
            ui._tvSelfHealRaf = 0;
            try {
                layoutOverlappingChartLines(ui);
                if (!ui._tvInRefreshGroupHighlight) refreshOrderGroupHighlight(ui);
            } catch (_) {}
        });
    }

    function layoutOverlappingChartLines(ui) {
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function') return;
        const allEntries = ui._getAllChartGroupEntries();
        if (allEntries.length === 0) return;
        if (ui._mouseIsDownInChart || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated) || ui._pendingTargetConfirm || ui._hoveredOrderTicket != null) {
            ui._tvDeferredSelfHealLayout = true;
            return;
        }
        ui._tvDeferredSelfHealLayout = false;
        try {
            const restoreAdapterLayout = (adapter, data) => {
                if (!adapter || !adapter._tvStaggerApplied || !adapter._tvBaseLineLoc || typeof adapter.setLineLength !== 'function') return false;
                if (data && adapter === data.projTpLine && data.lastProjTpSameAsTrig) return false;
                adapter.setLineLength(adapter._tvBaseLineLoc.len, adapter._tvBaseLineLoc.unit);
                adapter._tvStaggerApplied = false;
                ui._forceLineRedraw(adapter);
                return true;
            };

            const isolateTarget = ui._getIsolateOrderTicket();
            let hadUnpaintedAdapter = false;
            const visibleEntries = isolateTarget != null
                ? allEntries.filter(([t, d]) => String(t) === String(isolateTarget) || ui._isDraftGroupEntry(d))
                : allEntries;

            const railRes = computeSideRailReserves(ui, visibleEntries, isolateTarget);
            const rightReserve = railRes.rightDist;
            const leftReserve = railRes.leftDist;
            ui._tvRightRailReserve = rightReserve;
            ui._tvLeftRailReserve = leftReserve;

            let layoutChanged = false;
            const ensureBaseLoc = (adapter, isLeftSide) => {
                const dist = isLeftSide ? leftReserve : rightReserve;
                if (!adapter) return;
                if (!adapter._tvBaseLineLoc) {
                    adapter._tvBaseLineLoc = isLeftSide
                        ? { len: -dist, unit: 'pixel', leftDist: dist, isLeft: true }
                        : { len: dist, unit: 'pixel', rightDist: dist, isLeft: false };
                    if (!adapter._tvStaggerApplied && typeof adapter.setLineLength === 'function') {
                        const curLen = typeof adapter.getLineLength === 'function' ? Number(adapter.getLineLength()) : null;
                        const wantLen = isLeftSide ? -dist : dist;
                        if (curLen == null || Math.abs(curLen - wantLen) > 1) {
                            adapter.setLineLength(wantLen, 'pixel');
                            ui._forceLineRedraw(adapter);
                            layoutChanged = true;
                        }
                    }
                    return;
                }
                if (isLeftSide && adapter._tvBaseLineLoc.leftDist !== dist) {
                    adapter._tvBaseLineLoc.leftDist = dist;
                    adapter._tvBaseLineLoc.len = -dist;
                    if (!adapter._tvStaggerApplied && typeof adapter.setLineLength === 'function') {
                        adapter.setLineLength(-dist, 'pixel');
                        ui._forceLineRedraw(adapter);
                        layoutChanged = true;
                    }
                } else if (!isLeftSide && adapter._tvBaseLineLoc.rightDist !== dist) {
                    adapter._tvBaseLineLoc.rightDist = dist;
                    adapter._tvBaseLineLoc.len = dist;
                    if (!adapter._tvStaggerApplied && typeof adapter.setLineLength === 'function') {
                        adapter.setLineLength(dist, 'pixel');
                        ui._forceLineRedraw(adapter);
                        layoutChanged = true;
                    }
                }
            };

            const roleRank = { pos: 0, tp: 1, sl: 2, dyn: 3, proj_tp: 4 };
            const isSingleOrderHover = isolateTarget != null;
            const layoutSide = (sideItems, isLeftSide) => {
                if (sideItems.length === 0) return;
                if (isSingleOrderHover) {
                    // Single hovered/focused order hides all other orders — show full normal font size,
                    // but preserve any existing staggered X position so the card never jumps away from the cursor
                    for (const it of sideItems) {
                        const prevTier = Number(it.adapter._tvSqueezeTier || 0);
                        if (setCardSqueezeTier(ui, it.adapter, 0)) layoutChanged = true;
                        const isCmp = Boolean(it.adapter._tvCompactTarget);
                        it.h = isCmp ? 16 : 22;
                        if (prevTier !== 0) {
                            it.width = Math.max(50, Math.round(it.width * 1.18));
                        }
                    }
                    return;
                } else {
                    const byY = [...sideItems].sort((a, b) => a.y - b.y);
                    for (let i = 0; i < byY.length; i++) {
                        const it = byY[i];
                        let minDy = Infinity;
                        let clusterCnt = 0;
                        for (let j = 0; j < byY.length; j++) {
                            if (i === j) continue;
                            const dy = Math.abs(byY[j].y - it.y);
                            if (dy < minDy) minDy = dy;
                            if (dy <= 22) clusterCnt++;
                        }
                        const tier = (minDy < 15 || clusterCnt >= 3) ? 2 : ((minDy <= 23 || clusterCnt >= 1) ? 1 : 0);
                        const prevTier = Number(it.adapter._tvSqueezeTier || 0);
                        if (setCardSqueezeTier(ui, it.adapter, tier)) layoutChanged = true;
                        const isCmp = Boolean(it.adapter._tvCompactTarget);
                        const isMix = Boolean(it.adapter._tvMixedBuySell);
                        it.h = isMix ? (tier >= 1 ? 28 : 30) : (tier >= 2 ? 14 : (tier === 1 ? 15 : (isCmp ? 16 : 20)));
                        if (prevTier !== tier) {
                            const scale = tier >= 2 ? (prevTier === 0 ? 0.78 : 0.92) : (tier === 1 ? (prevTier === 0 ? 0.84 : 1.08) : 1.18);
                            it.width = Math.max(44, Math.round(it.width * scale));
                        }
                    }
                }

                if (sideItems.length <= 1) {
                    for (const it of sideItems) {
                        if (restoreAdapterLayout(it.adapter, it.data)) layoutChanged = true;
                    }
                    return;
                }

                // Order-focused layout: Entry cards (pos on right, pending Entry on left) ALWAYS claim edge lane first;
                // TP / SL / Dyn SL fit in any open edge slot or step inward cleanly around Entries without cascading into Lane 3.
                sideItems.sort((a, b) => {
                    const ra = roleRank[a.role] ?? 9;
                    const rb = roleRank[b.role] ?? 9;
                    if ((ra === 0) !== (rb === 0)) return ra === 0 ? -1 : 1;
                    if (Math.abs(a.y - b.y) > 2) return a.y - b.y;
                    const otA = Number((a.pos && a.pos.open_time) || 0);
                    const otB = Number((b.pos && b.pos.open_time) || 0);
                    if (otA !== otB) return otB - otA;
                    if (String(a.ticket) !== String(b.ticket)) return Number(b.ticket) - Number(a.ticket);
                    return ra - rb;
                });

                const placed = [];
                const vertOverlap = (a, b) => Math.abs(a.y - b.y) < ((a.h + b.h) * 0.5 + 2);
                for (const it of sideItems) {
                    const isEntry = (roleRank[it.role] ?? 9) === 0;
                    const gap = (it.adapter._tvSqueezeTier || 0) >= 1 ? 5 : 7;
                    // Never stagger two same-role items side-by-side: same-role collisions are merged in buildEntryClusters.
                    const peers = placed.filter(p => p.role !== it.role && vertOverlap(p, it));

                    if (isLeftSide) {
                        const maxLeftDist = Math.max(16, it.paneW - it.width - 16);
                        const overlapsLeft = (candLeft) => {
                            const clampedLeft = Math.min(Math.max(12, candLeft), Math.max(12, it.paneW - it.width - 12));
                            const candRight = clampedLeft + it.width;
                            return peers.some(p => !(candRight <= p.left - gap || clampedLeft >= p.right + gap));
                        };
                        if (peers.length === 0 || !overlapsLeft(it.natDist)) {
                            if (restoreAdapterLayout(it.adapter, it.data)) layoutChanged = true;
                            placed.push({ y: it.y, h: it.h, role: it.role, isEntry, left: it.natDist, right: it.natDist + it.width });
                            continue;
                        }
                        const cands = [it.natDist, ...peers.map(p => p.right + gap)]
                            .filter(c => c >= it.natDist - 0.5)
                            .sort((a, b) => a - b);
                        let chosenLeft = null;
                        for (const cLeft of cands) {
                        const clamped = Math.round(Math.max(leftReserve, Math.min(maxLeftDist, cLeft)));
                        if (!overlapsLeft(clamped)) { chosenLeft = clamped; break; }
                        }
                        if (chosenLeft === null) chosenLeft = Math.round(Math.max(leftReserve, Math.min(maxLeftDist, cands[0] || it.natDist)));
                        const targetLen = -chosenLeft;
                        const curLen = typeof it.adapter.getLineLength === 'function' ? it.adapter.getLineLength() : null;
                        const curUnit = typeof it.adapter.getLineLengthUnit === 'function' ? it.adapter.getLineLengthUnit() : null;
                        if (curUnit !== 'pixel' || Math.abs(Number(curLen) - targetLen) > 2) {
                            it.adapter.setLineLength(targetLen, 'pixel');
                            it.adapter._tvStaggerApplied = true;
                            ui._forceLineRedraw(it.adapter);
                            layoutChanged = true;
                        }
                        placed.push({ y: it.y, h: it.h, role: it.role, isEntry, left: chosenLeft, right: chosenLeft + it.width });
                        continue;
                    }

                    const maxRightDist = Math.max(16, it.paneW - it.width - 16);
                    const overlapsRight = (candDist) => {
                        const candRight = it.paneW - Math.min(it.paneW - it.width, candDist);
                        const candLeft = candRight - it.width;
                        return peers.some(p => !(candRight <= p.left - gap || candLeft >= p.right + gap));
                    };
                    if (peers.length === 0 || !overlapsRight(it.natDist)) {
                        if (restoreAdapterLayout(it.adapter, it.data)) layoutChanged = true;
                        const natRight = it.paneW - Math.min(it.paneW - it.width, it.natDist);
                        placed.push({ y: it.y, h: it.h, role: it.role, isEntry, left: natRight - it.width, right: natRight });
                        continue;
                    }
                    const cands = [it.natDist, ...peers.map(p => (it.paneW - p.left) + gap)]
                        .filter(c => c >= it.natDist - 0.5)
                        .sort((a, b) => a - b);
                    let chosenDist = null;
                    for (const cDist of cands) {
                        const clamped = Math.round(Math.max(rightReserve, Math.min(maxRightDist, cDist)));
                        if (!overlapsRight(clamped)) { chosenDist = clamped; break; }
                    }
                    if (chosenDist === null) chosenDist = Math.round(Math.max(rightReserve, Math.min(maxRightDist, cands[0] || it.natDist)));
                    const curLen = typeof it.adapter.getLineLength === 'function' ? it.adapter.getLineLength() : null;
                    const curUnit = typeof it.adapter.getLineLengthUnit === 'function' ? it.adapter.getLineLengthUnit() : null;
                    if (curUnit !== 'pixel' || Math.abs(Number(curLen) - chosenDist) > 2) {
                        it.adapter.setLineLength(chosenDist, 'pixel');
                        it.adapter._tvStaggerApplied = true;
                        ui._forceLineRedraw(it.adapter);
                        layoutChanged = true;
                    }
                    const finalRight = it.paneW - Math.min(it.paneW - it.width, chosenDist);
                    placed.push({ y: it.y, h: it.h, role: it.role, isEntry, left: finalRight - it.width, right: finalRight });
                }
            };

            const rightItems = [];
            const leftItems = [];
            let tierChanged = false;
            const layoutSideTracked = (items, isLeft) => {
                const prevMap = new Map(items.map(it => [it.adapter, Number(it.adapter._tvSqueezeTier || 0)]));
                layoutSide(items, isLeft);
                for (const it of items) {
                    if (Number(it.adapter._tvSqueezeTier || 0) !== prevMap.get(it.adapter)) tierChanged = true;
                }
            };
            for (const [ticket, data] of visibleEntries) {
                if (!data || data.destroyed) continue;
                const isLeftSide = (typeof ui._isLeftSideOrderData === 'function')
                    ? ui._isLeftSideOrderData(data)
                    : Boolean(data.isPendingOrderData && !(data.ord && data.ord.isDraft));
                const entryAdapter = data.posLine || data.line;
                const entryPos = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
                const isDraft = Boolean(entryPos && (entryPos.isDraft || String(entryPos.ticket) === '__DRAFT__'));
                const isBuy = String((entryPos && entryPos.type) || (data.ord && data.ord.type) || 'BUY').toUpperCase().includes('BUY');
                // Note: tpArmLine / slArmLine keep their dedicated 36% offset and must NEVER displace tpLine/slLine on hover
                for (const [role, adapter] of [['pos', entryAdapter], ['tp', data.tpLine], ['sl', data.slLine], ['dyn', data.dynSlLine], ['proj_tp', data.projTpLine]]) {
                    if (!adapter || typeof adapter.setLineLength !== 'function') continue;
                    if (!adapter._tvOrderRendererPatched) {
                        ui._patchLineOrderIdCanvasRenderer(adapter, ticket);
                    }
                    ensureBaseLoc(adapter, isLeftSide);
                    const m = ui._getLineCanvasHitMetrics(adapter);
                    const c = m && m.cache;
                    if (!m || !Number.isFinite(m.y) || !c || !Number.isFinite(c.left) || !Number.isFinite(c.right)) {
                        const hiddenOp = Number.isFinite(adapter._tvGroupOpacity) && adapter._tvGroupOpacity <= 0.01;
                        if (!isDraft && !hiddenOp) {
                            adapter._tvNeedsSelfHealLayout = true;
                            hadUnpaintedAdapter = true;
                        }
                        continue;
                    }
                    adapter._tvNeedsSelfHealLayout = false;
                    adapter._tvLayoutSeenByCluster = true;
                    const width = Math.max(44, Math.round(c.right - c.left));
                    const paneW = (m.pane && typeof m.pane.width === 'function' && Number.isFinite(m.pane.width()))
                        ? Number(m.pane.width())
                        : Math.max(820, Math.round(c.right * 1.9));
                    const natDist = isLeftSide ? (adapter._tvBaseLineLoc.leftDist || 16) : (adapter._tvBaseLineLoc.rightDist || 16);
                    const item = { ticket, pos: entryPos, data, role, adapter, y: m.y, width, paneW, natDist, isLeftSide, isBuy, isDraft };
                    if (isLeftSide) leftItems.push(item);
                    else rightItems.push(item);
                }
            }

            const prevClusterSig = String(ui._tvLastClusterLayoutSig || '');
            let nextClusterSig = 'none';
            if (isolateTarget == null) {
                const rawItems = [...rightItems, ...leftItems].filter(it => !it.isDraft && (it.role === 'pos' || it.role === 'tp' || it.role === 'sl' || it.role === 'dyn'));
                const cRes = buildEntryClusters(ui, rawItems, ui._tvExpandedClusterKey || null);
                ui._tvClusterByAdapter = cRes.byAdapter;
                ui._tvClusterByTicketRole = cRes.byTicketRole;
                ui._tvClusterActiveByTicket = cRes.activeByTicket;
                ui._tvClusterByKey = cRes.byKey;
                ui._tvClusterHiddenAdapters = cRes.hiddenAdapters;
                ui._tvClusterHiddenPeers = cRes.hiddenPeers;
                ui._tvAllEntryClustersByKey = cRes.allClustersByKey;
                const allTicketRole = new Map();
                const allActiveTicket = new Map();
                for (const b of cRes.allClustersByKey.values()) {
                    for (const m of b.members) {
                        const mr = _getMemberRole(b, m);
                        allTicketRole.set(`${m.ticket}:${mr}`, b);
                        if (mr === 'pos') allActiveTicket.set(String(m.ticket), b);
                    }
                }
                ui._tvAllClusterByTicketRole = allTicketRole;
                ui._tvAllClusterActiveByTicket = allActiveTicket;
                for (const it of rawItems) {
                    const isHidden = cRes.hiddenAdapters.has(it.adapter);
                    it.adapter._tvClusterHiddenPeer = isHidden;
                    if (isHidden) restoreAdapterLayout(it.adapter, it.data);
                }
                if (cRes.hiddenAdapters.size > 0) {
                    for (let i = rightItems.length - 1; i >= 0; i--) {
                        if (cRes.hiddenAdapters.has(rightItems[i].adapter)) {
                            rightItems.splice(i, 1);
                        }
                    }
                    for (let i = leftItems.length - 1; i >= 0; i--) {
                        if (cRes.hiddenAdapters.has(leftItems[i].adapter)) {
                            leftItems.splice(i, 1);
                        }
                    }
                }
                nextClusterSig = `${Array.from(cRes.byKey.keys()).sort().join('|')}#${String(ui._tvExpandedClusterKey || '')}`;
            } else {
                ui._tvClusterByAdapter = new Map();
                ui._tvClusterByTicketRole = new Map();
                ui._tvClusterActiveByTicket = new Map();
                ui._tvClusterByKey = new Map();
                ui._tvClusterHiddenAdapters = new Set();
                ui._tvClusterHiddenPeers = new Set();
                for (const it of rightItems) { if (it.adapter) it.adapter._tvClusterHiddenPeer = false; }
                for (const it of leftItems) { if (it.adapter) it.adapter._tvClusterHiddenPeer = false; }
            }
            ui._tvLastClusterLayoutSig = nextClusterSig;
            if (nextClusterSig !== prevClusterSig) layoutChanged = true;

            layoutSideTracked(rightItems, false);
            layoutSideTracked(leftItems, true);
            if (hadUnpaintedAdapter) {
                const tries = Number(ui._tvUnpaintedHealCount || 0);
                if (tries < 8 && !ui._tvUnpaintedHealTimer) {
                    ui._tvUnpaintedHealCount = tries + 1;
                    ui._tvUnpaintedHealTimer = setTimeout(() => {
                        ui._tvUnpaintedHealTimer = null;
                        layoutOverlappingChartLines(ui);
                    }, 45);
                }
            } else {
                ui._tvUnpaintedHealCount = 0;
                if (ui._tvUnpaintedHealTimer) { clearTimeout(ui._tvUnpaintedHealTimer); ui._tvUnpaintedHealTimer = null; }
            }
            if (layoutChanged) {
                if (!ui._tvInRefreshGroupHighlight) {
                    refreshOrderGroupHighlight(ui);
                } else {
                    requestAnimationFrame(() => ui._refreshOrderGroupHighlight());
                }
                if (tierChanged && !ui._tvTierRelayoutQueued) {
                    ui._tvTierRelayoutQueued = true;
                    setTimeout(() => {
                        ui._tvTierRelayoutQueued = false;
                        layoutOverlappingChartLines(ui);
                    }, 40);
                }
            }
        } catch (_) {}
    }

    function collectRailSpecs(ui, entries, primaryTicket) {
        const specs = [];
        const isVis = (ad) => {
            if (!ad) return false;
            if (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.05) return false;
            if (typeof ad.getPrice === 'function') {
                try {
                    if ('_line' in ad && (!ad._line || ad._line._isDestroyed)) return false;
                    if (!(Number(ad.getPrice()) > 0)) return false;
                } catch (_) { return false; }
            }
            return true;
        };
        const multi = entries.length > 1;
        const stealthTarget = ui._hoveredStealthTarget;

        for (const [ticket, data] of entries) {
            if (!data || data.destroyed) continue;
            const entryAd = data.posLine || data.line;
            if (!isVis(entryAd)) continue;
            const pm = ui._getLineCanvasHitMetrics(entryAd);
            if (!pm || !Number.isFinite(pm.y)) continue;
            const pH = (pm.pane && typeof pm.pane.height === 'function' && Number(pm.pane.height()) > 0) ? Number(pm.pane.height()) : 1600;
            const yLim = Math.max(4000, pH * 4);
            if (Math.abs(pm.y) > yLim) continue;

            const safeMetrics = (ad) => {
                if (!isVis(ad)) return null;
                const m = ui._getLineCanvasHitMetrics(ad);
                if (!m || !Number.isFinite(m.y) || Math.abs(m.y) > yLim) return null;
                return m;
            };
            const stealthFocus = Boolean(stealthTarget && String(stealthTarget.ticket) === String(ticket));
            const tm = safeMetrics(data.tpLine);
            const sm = safeMetrics(data.slLine);
            const dm = safeMetrics(data.dynSlLine);
            const prm = safeMetrics(data.projTpLine);
            const tam = safeMetrics(data.tpArmLine);
            const sam = safeMetrics(data.slArmLine);

            const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
            const isBuy = String((posLike && posLike.type) || 'BUY').toUpperCase().includes('BUY');
            const sideColor = isBuy ? '#2962ff' : '#f23645';

            let rawDots = [];
            if (!multi && stealthFocus) {
                rawDots = stealthTarget.field === 'tp'
                    ? [
                        tm && Number.isFinite(tm.y) ? { y: tm.y, m: tm, color: '#089981' } : null,
                        tam && Number.isFinite(tam.y) ? { y: tam.y, m: tam, color: (data.lastTpArmMode === 'armed' ? '#8b5cf6' : '#0ea5e9') } : null
                    ].filter(Boolean)
                    : [
                        sm && Number.isFinite(sm.y) ? { y: sm.y, m: sm, color: '#f97316' } : null,
                        dm && Number.isFinite(dm.y) ? { y: dm.y, m: dm, color: '#8b5cf6' } : null,
                        sam && Number.isFinite(sam.y) ? { y: sam.y, m: sam, color: (data.lastSlArmMode === 'armed' ? '#8b5cf6' : '#f59e0b') } : null
                    ].filter(Boolean);
            } else {
                rawDots = [
                    { y: pm.y, m: pm, color: sideColor, isEntry: true },
                    tm && Number.isFinite(tm.y) ? { y: tm.y, m: tm, color: '#089981' } : null,
                    tam && Number.isFinite(tam.y) ? { y: tam.y, m: tam, color: (data.lastTpArmMode === 'armed' ? '#8b5cf6' : '#0ea5e9') } : null,
                    sm && Number.isFinite(sm.y) ? { y: sm.y, m: sm, color: '#f97316' } : null,
                    dm && Number.isFinite(dm.y) ? { y: dm.y, m: dm, color: '#8b5cf6' } : null,
                    prm && Number.isFinite(prm.y) ? { y: prm.y, m: prm, color: '#0d9488' } : null,
                    sam && Number.isFinite(sam.y) ? { y: sam.y, m: sam, color: (data.lastSlArmMode === 'armed' ? '#8b5cf6' : '#f59e0b') } : null
                ].filter(Boolean);
            }
            if (rawDots.length < 2) continue;

            const ys = rawDots.map(d => d.y);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            const rightEdges = rawDots.map(d => d.m && d.m.cache ? d.m.cache.right : NaN).filter(Number.isFinite);
            const leftEdges = rawDots.map(d => d.m && d.m.cache ? d.m.cache.left : NaN).filter(Number.isFinite);
            const isPrimary = primaryTicket != null && String(ticket) === String(primaryTicket);

            specs.push({
                ticket,
                data,
                isLeft: (typeof ui._isLeftSideOrderData === 'function')
                    ? ui._isLeftSideOrderData(data)
                    : Boolean(data.isPendingOrderData && !(data.ord && data.ord.isDraft)),
                isPrimary,
                sideColor,
                minY,
                maxY,
                dots: rawDots,
                rightEdges,
                leftEdges,
                sampleMetric: pm
            });
        }
        return specs;
    }

    function assignRailLanes(sideSpecs) {
        if (!sideSpecs.length) return 0;
        sideSpecs.sort((a, b) => {
            if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
            const spanA = a.maxY - a.minY;
            const spanB = b.maxY - b.minY;
            if (Math.abs(spanA - spanB) > 4) return spanA - spanB;
            return a.minY - b.minY;
        });
        const laneSpans = [];
        for (const spec of sideSpecs) {
            let chosen = -1;
            for (let li = 0; li < laneSpans.length; li++) {
                const conflicts = laneSpans[li].some(iv => !(spec.maxY < iv.minY - 8 || spec.minY > iv.maxY + 8));
                if (!conflicts) { chosen = li; break; }
            }
            if (chosen < 0) {
                chosen = laneSpans.length;
                laneSpans.push([]);
            }
            laneSpans[chosen].push({ minY: spec.minY, maxY: spec.maxY });
            spec.lane = chosen;
        }
        return laneSpans.length;
    }

    function computeSideRailReserves(ui, visibleEntries, isolateTarget) {
        if (isolateTarget != null || !visibleEntries || visibleEntries.length <= 1) {
            return { rightDist: 16, leftDist: 16, rightLanes: 1, leftLanes: 1 };
        }
        const primaryT = (typeof ui._getIsolateOrderTicket === 'function' ? ui._getIsolateOrderTicket() : null) ?? ui._focusedOrderTicket ?? null;
        const specs = collectRailSpecs(ui, visibleEntries, primaryT);
        const rightLanes = assignRailLanes(specs.filter(s => !s.isLeft));
        const leftLanes = assignRailLanes(specs.filter(s => s.isLeft));
        const rightDist = rightLanes >= 2 ? Math.min(44, 8 + rightLanes * 9) : 16;
        const leftDist = leftLanes >= 2 ? Math.min(44, 8 + leftLanes * 9) : 16;
        return { rightDist, leftDist, rightLanes, leftLanes };
    }

    function _syncSafeZoneDockOverlap(iframeDoc, zoneCfg, cRect) {
        try {
            if (!iframeDoc || !iframeDoc.getElementById) return;
            const docks = ['tv-native-onchart-trade-widget', 'tv-mt5-onchart-widget']
                .map(id => iframeDoc.getElementById(id))
                .filter(Boolean);
            if (!docks.length) return;
            const picker = document.getElementById('tv-cluster-picker');
            const pRect = (picker && picker.style.display !== 'none' && picker.getBoundingClientRect) ? picker.getBoundingClientRect() : null;
            const ifr = document.querySelector('iframe[id^="tradingview_"]');
            const ifRect = ifr && ifr.getBoundingClientRect ? ifr.getBoundingClientRect() : { left: 0, top: 0 };
            let effZone = zoneCfg;
            let effCRect = cRect;
            if (!effZone) {
                const zEl = iframeDoc.getElementById('tv-hover-safe-zone');
                const brk = iframeDoc.getElementById('tv-order-group-bracket');
                if (zEl && zEl.style.display !== 'none' && brk && brk.style.display !== 'none') {
                    const zr = zEl.getBoundingClientRect();
                    if (zr && zr.width > 0 && zr.height > 0) {
                        effZone = { bx: zr.left, by: zr.top, bw: zr.width, bh: zr.height };
                        effCRect = { left: 0, top: 0 };
                    }
                }
            }
            for (const dockW of docks) {
                let hideDock = false;
                const dr = typeof dockW.getBoundingClientRect === 'function' ? dockW.getBoundingClientRect() : null;
                if (dr && dr.width > 0 && dr.height > 0) {
                    if (effZone && effCRect) {
                        const zL = effCRect.left + effZone.bx;
                        const zR = zL + effZone.bw;
                        const zT = effCRect.top + effZone.by;
                        const zB = zT + effZone.bh;
                        if (!(zR < dr.left - 6 || zL > dr.right + 6 || zB < dr.top - 6 || zT > dr.bottom + 6)) {
                            hideDock = true;
                        }
                    }
                    if (!hideDock && pRect && pRect.width > 0 && pRect.height > 0) {
                        const pkL = pRect.left - ifRect.left;
                        const pkR = pRect.right - ifRect.left;
                        const pkT = pRect.top - ifRect.top;
                        const pkB = pRect.bottom - ifRect.top;
                        if (!(pkR < dr.left - 4 || pkL > dr.right + 4 || pkB < dr.top - 4 || pkT > dr.bottom + 4)) {
                            hideDock = true;
                        }
                    }
                }
                dockW._tvHiddenBySafeZone = hideDock;
                dockW.style.transition = 'opacity 0.14s ease';
                dockW.style.opacity = hideDock ? '0' : '1';
                dockW.style.visibility = hideDock ? 'hidden' : 'visible';
                dockW.style.pointerEvents = hideDock ? 'none' : '';
            }
        } catch (_) {}
    }

    function renderOrderGroupBrackets(ui, iframeDocOverride = null, activeTicket = null) {
        try {
            if (!ui) return;
            ensurePaneDrawOrderPatched(ui);
            const iframeDoc = ui._resolveIframeDoc(iframeDocOverride);
            if (!iframeDoc) return;
            let rail = iframeDoc.getElementById('tv-order-group-bracket');
            const allEntries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
            if (!allEntries.length) {
                if (rail) {
                    const z = rail.querySelector('#tv-hover-safe-zone');
                    if (z) z.style.display = 'none';
                    rail.style.display = 'none';
                }
                _syncSafeZoneDockOverlap(iframeDoc, null, null);
                return;
            }
            const editTicket = (ui._pendingTargetConfirm && !ui._pendingTargetConfirm.clusterBundle && ui._pendingTargetConfirm.ticket != null) ? ui._pendingTargetConfirm.ticket : null;
            const isolateTarget = editTicket ?? ui._hoveredOrderTicket ?? ((ui._posDragSession && ui._posDragSession.pos && ui._posDragSession.pos.ticket) || ui._draggingTargetTicket || (ui._pendingTargetConfirm && ui._pendingTargetConfirm.ticket) || null);
            const entries = isolateTarget != null
                ? allEntries.filter(([t, d]) => String(t) === String(isolateTarget) || ui._isDraftGroupEntry(d))
                : allEntries;
            const primaryT = activeTicket ?? isolateTarget ?? ui._focusedOrderTicket ?? null;
            const specs = collectRailSpecs(ui, entries, primaryT);
            const hoverTicketForZone = (ui._hoveredOrderTicket != null) ? ui._hoveredOrderTicket : isolateTarget;
            const hoverPair = hoverTicketForZone != null
                ? allEntries.find(([t, d]) => d && !d.destroyed && String(t) === String(hoverTicketForZone))
                : null;
            const hoverData = hoverPair && hoverPair[1];
            const hoverEntryAd = hoverData ? (hoverData.posLine || hoverData.line || hoverData.slLine || hoverData.tpLine || hoverData.dynSlLine) : null;
            const hoverSampleM = hoverEntryAd && typeof ui._getLineCanvasHitMetrics === 'function'
                ? ui._getLineCanvasHitMetrics(hoverEntryAd)
                : null;
            if (!specs.length && !hoverSampleM && !(hoverData && ui._hoveredOrderOrigRect)) {
                if (rail) {
                    const z = rail.querySelector('#tv-hover-safe-zone');
                    if (z) z.style.display = 'none';
                    rail.style.display = 'none';
                }
                _syncSafeZoneDockOverlap(iframeDoc, null, null);
                return;
            }

            const sampleM = (specs[0] && specs[0].sampleMetric) || hoverSampleM;
            const canvas = ui._getMainChartPaneCanvas(iframeDoc, sampleM);
            const cRect = canvas && typeof canvas.getBoundingClientRect === 'function'
                ? canvas.getBoundingClientRect()
                : { top: 0, left: 0, width: 800, height: 500 };

            const rightSpecs = specs.filter(s => !s.isLeft);
            const leftSpecs = specs.filter(s => s.isLeft);
            const rightLanes = assignRailLanes(rightSpecs);
            const leftLanes = assignRailLanes(leftSpecs);
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const haloBg = isDark ? '#131722' : '#ffffff';

            const ovRoot = iframeDoc.getElementById('overlap-manager-root');
            if (!rail) {
                rail = iframeDoc.createElement('div');
                rail.id = 'tv-order-group-bracket';
                if (ovRoot && ovRoot.parentNode === iframeDoc.body) {
                    iframeDoc.body.insertBefore(rail, ovRoot);
                } else {
                    iframeDoc.body.appendChild(rail);
                }
            } else if (ovRoot && ovRoot.parentNode === iframeDoc.body) {
                // Keep bracket overlay strictly before #overlap-manager-root so TradingView menus/dialogs paint above it
                const cmp = rail.compareDocumentPosition ? rail.compareDocumentPosition(ovRoot) : 0;
                if (cmp && !(cmp & 4)) {
                    iframeDoc.body.insertBefore(rail, ovRoot);
                }
            }
            let railZ = 8;
            if (ovRoot) {
                try {
                    const winRef = iframeDoc.defaultView || window;
                    let minOvZ = Infinity;
                    let hasUnindexedOv = false;
                    const ovRootZ = parseInt(winRef.getComputedStyle(ovRoot).zIndex || '', 10);
                    if (Number.isFinite(ovRootZ) && ovRootZ > 0) minOvZ = Math.min(minOvZ, ovRootZ);
                    const ovPopups = ovRoot.querySelectorAll(':scope > *, [role="menu"], [role="listbox"], [role="dialog"], [data-dialog-name], [class*="menu"], [class*="popup"], [class*="dialog"]');
                    for (let oi = 0; oi < ovPopups.length; oi++) {
                        const oEl = ovPopups[oi];
                        if (!oEl) continue;
                        const oCs = winRef.getComputedStyle(oEl);
                        if (!oCs || oCs.display === 'none' || oCs.visibility === 'hidden' || oCs.pointerEvents === 'none' || Number(oCs.opacity || 1) < 0.05) continue;
                        const oZ = parseInt(oCs.zIndex || '', 10);
                        if (Number.isFinite(oZ) && oZ > 0) {
                            minOvZ = Math.min(minOvZ, oZ);
                        } else {
                            const oR = oEl.getBoundingClientRect();
                            if (oR && oR.width > 40 && oR.height > 40) hasUnindexedOv = true;
                        }
                    }
                    if (Number.isFinite(minOvZ)) {
                        railZ = Math.max(1, Math.min(8, minOvZ - 1));
                    } else if (hasUnindexedOv) {
                        railZ = 'auto';
                    }
                } catch (_) {}
            }
            const nextRailCss = `position:fixed;pointer-events:none;z-index:${railZ};top:${Math.round(cRect.top)}px;left:${Math.round(cRect.left)}px;width:${Math.round(cRect.width)}px;height:${Math.round(cRect.height)}px;display:block;overflow:hidden;`;
            if (rail._tvLastCss !== nextRailCss) {
                rail._tvLastCss = nextRailCss;
                rail.style.cssText = nextRailCss;
            }

            const paneW = Math.max(0, Math.round(cRect.width));
            const paneH = Math.max(0, Math.round(cRect.height));
            const hSt = ui._hoverScaleState;
            let zoneCfg = null;
            if (hoverTicketForZone != null && !ui._hoverFromDock && !ui._touchHoverPinned && !(hSt && hSt.restoring)) {
                const zb = getOrderCorridorBounds(ui, hoverTicketForZone);
                if (zb && paneW > 40 && paneH > 40) {
                    const bx = Math.max(2, Math.round(zb.corrLeft));
                    const bRight = Math.min(paneW - 2, Math.round(zb.corrRight));
                    const by = Math.max(2, Math.round(zb.corrTop));
                    const bBot = Math.min(paneH - 2, Math.round(zb.corrBottom));
                    const bw = bRight - bx;
                    const bh = bBot - by;
                    if (bw >= 24 && bh >= 24) {
                        const spec0 = specs[0];
                        const hPosLike = hoverData && (hoverData.pos || (hoverData.ord ? ui._asPositionLikeForOrd(hoverData.ord) : null));
                        const hBuy = hPosLike ? String(hPosLike.type || 'BUY').toUpperCase().includes('BUY') : true;
                        const baseCol = (spec0 && spec0.sideColor) ? spec0.sideColor : (hBuy ? '#2962ff' : '#f23645');
                        const isSellTint = String(baseCol).toLowerCase().includes('f23645');
                        const tintRgb = isSellTint ? '242,54,69' : (zb.isLeft ? '245,158,11' : '41,98,255');
                        const chipX = zb.isLeft ? 'left:8px;' : 'right:8px;';
                        const chipY = (by + bh + 18 <= paneH)
                            ? 'bottom:-16px;'
                            : (by >= 18 ? 'top:-16px;' : '');
                        zoneCfg = {
                            ticket: String(hoverTicketForZone),
                            bx, by, bw, bh,
                            isLeft: zb.isLeft,
                            animatingScale: Boolean(hSt && hSt.animRaf != null),
                            brdCol: `rgba(${tintRgb},${isDark ? '0.44' : '0.36'})`,
                            tickCol: `rgba(${tintRgb},${isDark ? '0.75' : '0.68'})`,
                            bgCol: `rgba(${tintRgb},${isDark ? '0.028' : '0.020'})`,
                            chipBg: isDark ? 'rgba(19,23,34,0.88)' : 'rgba(255,255,255,0.94)',
                            chipPos: chipY ? `${chipY}${chipX}` : '',
                        };
                    }
                }
            }
            const renderSide = (list, laneTotal, isLeftSide) => list.map((s) => {
                const rawTop = Math.round(s.minY);
                const rawBot = Math.round(s.maxY);
                if (rawBot < 0 || rawTop > paneH) return '';
                const stepPx = 9;
                const x = isLeftSide
                    ? Math.max(4, Math.min(Math.round(cRect.width - 8), (laneTotal <= 1 ? (s.leftEdges.length ? Math.min(...s.leftEdges) - 8 : 8) : (4 + (laneTotal - 1 - s.lane) * stepPx))))
                    : Math.min(Math.round(cRect.width - 4), Math.max(20, (laneTotal <= 1 ? (s.rightEdges.length ? Math.max(...s.rightEdges) + 6 : cRect.width - 10) : (cRect.width - 5 - s.lane * stepPx))));
                const top = Math.max(0, rawTop);
                const bot = Math.min(paneH, rawBot);
                const h = Math.max(2, bot - top);
                const multiRailOp = (isolateTarget == null && specs.length > 1 && !s.isPrimary && primaryT != null) ? 0.86 : 1;
                const lineW = (s.isPrimary || specs.length === 1) ? 1.5 : 1;
                const dotsHtml = s.dots
                    .filter((d) => d.y >= -4 && d.y <= paneH + 4)
                    .map((d) => {
                        const dy = Math.round(d.y - top);
                        if (d.isEntry) {
                            return `<span data-marker="entry-dot" style="position:absolute;left:-2.5px;top:${dy - 3}px;width:6px;height:6px;border-radius:50%;background:${d.color};box-shadow:0 0 0 1px ${s.sideColor},0 0 0 2px ${haloBg};"></span>`;
                        }
                        return `<span data-marker="target-diamond" style="position:absolute;left:-3px;top:${dy - 3.5}px;width:7px;height:7px;transform:rotate(45deg);background:${haloBg};border:1.5px solid ${d.color};box-shadow:0 0 0 1px ${haloBg};box-sizing:border-box;"></span>`;
                    }).join('');
                return `<div style="position:absolute;left:${Math.round(x)}px;top:${top}px;width:2px;height:${h}px;opacity:${multiRailOp};">
                    <div style="position:absolute;left:0;top:0;bottom:0;width:${lineW}px;background:${s.sideColor};"></div>
                    ${dotsHtml}
                </div>`;
            }).join('');

            let zoneEl = rail.querySelector('#tv-hover-safe-zone');
            let linesEl = rail.querySelector('#tv-order-rail-lines');
            if (!linesEl) {
                rail.innerHTML = '';
                zoneEl = iframeDoc.createElement('div');
                zoneEl.id = 'tv-hover-safe-zone';
                zoneEl.style.opacity = '0';
                zoneEl.style.display = 'none';
                linesEl = iframeDoc.createElement('div');
                linesEl.id = 'tv-order-rail-lines';
                rail.appendChild(zoneEl);
                rail.appendChild(linesEl);
            }
            let zoneMoved = false;
            if (zoneCfg && zoneEl) {
                const isNewZone = zoneEl.style.display === 'none' || zoneEl.getAttribute('data-ticket') !== zoneCfg.ticket;
                const nextZoneKey = `${zoneCfg.ticket}:${zoneCfg.bx}:${zoneCfg.by}:${zoneCfg.bw}:${zoneCfg.bh}:${zoneCfg.brdCol}`;
                if (isNewZone) {
                    zoneMoved = true;
                    zoneEl._tvLastZoneKey = nextZoneKey;
                    const geomTrans = 'opacity 0.10s ease-out';
                    const lblHtml = zoneCfg.chipPos
                        ? `<span data-c="lbl" style="position:absolute;${zoneCfg.chipPos}padding:0 5px;border-radius:3px;background:${zoneCfg.chipBg};border:1px solid ${zoneCfg.brdCol};color:${zoneCfg.tickCol};font-size:9px;font-weight:600;line-height:13px;white-space:nowrap;">Safe hover zone</span>`
                        : '';
                    zoneEl.innerHTML = `
                        <span data-c="tl" style="position:absolute;top:-1px;left:-1px;width:8px;height:8px;border-top:2px solid ${zoneCfg.tickCol};border-left:2px solid ${zoneCfg.tickCol};border-top-left-radius:7px;"></span>
                        <span data-c="tr" style="position:absolute;top:-1px;right:-1px;width:8px;height:8px;border-top:2px solid ${zoneCfg.tickCol};border-right:2px solid ${zoneCfg.tickCol};border-top-right-radius:7px;"></span>
                        <span data-c="bl" style="position:absolute;bottom:-1px;left:-1px;width:8px;height:8px;border-bottom:2px solid ${zoneCfg.tickCol};border-left:2px solid ${zoneCfg.tickCol};border-bottom-left-radius:7px;"></span>
                        <span data-c="br" style="position:absolute;bottom:-1px;right:-1px;width:8px;height:8px;border-bottom:2px solid ${zoneCfg.tickCol};border-right:2px solid ${zoneCfg.tickCol};border-bottom-right-radius:7px;"></span>
                        ${lblHtml}`;
                    zoneEl.setAttribute('data-ticket', zoneCfg.ticket);
                    zoneEl.style.cssText = `position:absolute;left:${zoneCfg.bx}px;top:${zoneCfg.by}px;width:${zoneCfg.bw}px;height:${zoneCfg.bh}px;border:1px dashed ${zoneCfg.brdCol};background:${zoneCfg.bgCol};border-radius:8px;box-sizing:border-box;pointer-events:none;display:block;opacity:0;transition:${geomTrans};`;
                    const raf = (iframeDoc.defaultView && iframeDoc.defaultView.requestAnimationFrame) || requestAnimationFrame;
                    raf(() => {
                        if (zoneEl && zoneEl.getAttribute('data-ticket') === zoneCfg.ticket) {
                            zoneEl.style.opacity = '1';
                        }
                    });
                } else if (zoneEl._tvLastZoneKey !== nextZoneKey) {
                    zoneMoved = true;
                    zoneEl._tvLastZoneKey = nextZoneKey;
                    zoneEl.style.transition = 'opacity 0.10s ease-out';
                    zoneEl.style.display = 'block';
                    zoneEl.style.left = `${zoneCfg.bx}px`;
                    zoneEl.style.top = `${zoneCfg.by}px`;
                    zoneEl.style.width = `${zoneCfg.bw}px`;
                    zoneEl.style.height = `${zoneCfg.bh}px`;
                    zoneEl.style.borderColor = zoneCfg.brdCol;
                    zoneEl.style.background = zoneCfg.bgCol;
                    zoneEl.style.opacity = '1';
                }
            } else if (zoneEl && zoneEl.style.display !== 'none') {
                zoneMoved = true;
                zoneEl._tvLastZoneKey = '';
                zoneEl.removeAttribute('data-ticket');
                zoneEl.style.display = 'none';
                zoneEl.style.opacity = '0';
            }
            if (zoneMoved) {
                _syncSafeZoneDockOverlap(iframeDoc, (zoneCfg && zoneEl && zoneEl.style.display !== 'none') ? zoneCfg : null, cRect);
            }
            if (!specs.length && !zoneCfg) {
                if (rail.style.display !== 'none') rail.style.display = 'none';
                linesEl._tvLastHtml = '';
                return;
            }
            const nextLinesHtml = renderSide(rightSpecs, rightLanes, false) + renderSide(leftSpecs, leftLanes, true);
            if (linesEl._tvLastHtml !== nextLinesHtml) {
                linesEl._tvLastHtml = nextLinesHtml;
                linesEl.innerHTML = nextLinesHtml;
            }
        } catch (_) {}
    }

    function isCardHoveredForClose(r) {
        const mgr = (r && r._tvGroupMgr) || window.TradeUI;
        const la = r && r._tvLineAdapter;
        if (la && String(la._tvGroupTicket) === '__DRAFT__') return true;
        if (r && r._adapter && mgr && mgr.nativeOrderLines) {
            const d = mgr.nativeOrderLines.get('__DRAFT__');
            if (d && d.line && (d.line._line === r._adapter || d.line === la)) return true;
        }
        if (!mgr || !la) return false;
        const t = la._tvGroupTicket;
        if (String(t) === '__DRAFT__') return true;
        const pend = mgr._pendingTargetConfirm;
        if (pend && String(pend.ticket) === String(t)) {
            if (pend.actionType === 'close_position' || pend.actionType === 'cancel_order') return false;
            return true;
        }
        if (mgr._hoveredOrderTicket != null && String(mgr._hoveredOrderTicket) === String(t)) return true;
        if (mgr._hoveredLineAdapter === la) return true;
        return false;
    }

    function isAutoCancelCloseConfirm() {
        return false;
    }

    function clearCloseAutoCancel(ui) {
        if (ui && ui._closeConfirmAutoCancelTimer) {
            clearTimeout(ui._closeConfirmAutoCancelTimer);
            ui._closeConfirmAutoCancelTimer = null;
        }
    }

    function scheduleCloseAutoCancel(ui, delayMs = 180) {
        if (!ui || !isAutoCancelCloseConfirm(ui)) {
            clearCloseAutoCancel(ui);
            return;
        }
        if (ui._hoveringCloseActions || ui._touchHoverPinned) return;
        if (ui._closeConfirmAutoCancelTimer) return;
        ui._closeConfirmAutoCancelTimer = setTimeout(() => {
            ui._closeConfirmAutoCancelTimer = null;
            if (!ui || ui._hoveringCloseActions || ui._touchHoverPinned || !isAutoCancelCloseConfirm(ui)) return;
            const cur = ui._pendingTargetConfirm;
            const isCloseOrCancel = cur && (cur.actionType === 'close_position' || cur.actionType === 'cancel_order');
            if (typeof ui._dismissTargetConfirmBar === 'function') {
                ui._dismissTargetConfirmBar({ revert: !isCloseOrCancel });
            }
            if (!ui.isMouseOverChart && typeof ui._applyChartHoverState === 'function') {
                ui._hoveredLineTarget = null;
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            hideMobileOrderHud(ui);
                ui._applyChartHoverState(null, null, null, null);
            }
        }, delayMs);
    }

    function computeOrderLineLoc(adapter, availW, totalW) {
        const rem = availW - totalW;
        const unit = adapter && typeof adapter.getLineLengthUnit === 'function' ? adapter.getLineLengthUnit() : 'pixel';
        const len = adapter && typeof adapter.getLineLength === 'function' ? Number(adapter.getLineLength()) : 16;
        if (unit === 'percentage') {
            const dist = Math.max((len / 100) * availW, 1);
            const right = Math.round(availW - Math.min(rem, dist));
            return { left: right - totalW, right };
        }
        if (len < 0) {
            const left = Math.round(Math.min(rem, -len));
            return { left, right: left + totalW };
        }
        const right = Math.round(availW - Math.min(rem, len));
        return { left: right - totalW, right };
    }

    function buildRoundRectPath(ctx, x, y, w, h, radii) {
        const [tl, tr, br, bl] = radii;
        ctx.beginPath();
        ctx.moveTo(x + tl, y);
        ctx.lineTo(x + w - tr, y);
        if (tr > 0) ctx.arcTo(x + w, y, x + w, y + tr, tr);
        else ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + h - br);
        if (br > 0) ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
        else ctx.lineTo(x + w, y + h);
        ctx.lineTo(x + bl, y + h);
        if (bl > 0) ctx.arcTo(x, y + h, x, y + h - bl, bl);
        else ctx.lineTo(x, y + h);
        ctx.lineTo(x, y + tl);
        if (tl > 0) ctx.arcTo(x, y, x + tl, y, tl);
        else ctx.lineTo(x, y);
        ctx.closePath();
    }

    function buildChevronTagPath(ctx, x, y, w, h, rad, tipW) {
        const r = Math.min(rad, Math.floor(h / 2));
        const tw = tipW > 0 ? Math.min(tipW, Math.max(4, Math.floor(w * 0.25))) : 0;
        const midY = y + h / 2;
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - tw, y);
        if (tw > 0) {
            ctx.lineTo(x + w, midY);
            ctx.lineTo(x + w - tw, y + h);
        } else {
            ctx.lineTo(x + w, y + h);
        }
        ctx.lineTo(x + r, y + h);
        ctx.arcTo(x, y + h, x, y + h - r, r);
        ctx.lineTo(x, y + r);
        ctx.arcTo(x, y, x + r, y, r);
        ctx.closePath();
    }

    function buildCardOuterPath(ctx, x, y, w, h, rad, tipW) {
        if (tipW > 0) buildChevronTagPath(ctx, x, y, w, h, rad, tipW);
        else buildRoundRectPath(ctx, x, y, w, h, [rad, rad, rad, rad]);
    }

    function drawCrossIcon(ctx, x, y, w, h, color) {
        if (!(w > 6 && h > 6)) return;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const s = Math.max(0.72, Math.min(1.05, Math.min(w, h) / 17));
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(s, s);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        // Top handle & lid
        ctx.moveTo(-1.8, -5.2);
        ctx.lineTo(1.8, -5.2);
        ctx.moveTo(-4.8, -3.5);
        ctx.lineTo(4.8, -3.5);
        // Tapered bin
        ctx.moveTo(-3.6, -3.5);
        ctx.lineTo(-2.9, 4.4);
        ctx.arcTo(-2.8, 5.2, -1.9, 5.2, 0.9);
        ctx.lineTo(1.9, 5.2);
        ctx.arcTo(2.8, 5.2, 2.9, 4.4, 0.9);
        ctx.lineTo(3.6, -3.5);
        // Inner vertical slats
        ctx.moveTo(-1.3, -1.4);
        ctx.lineTo(-1.1, 3.0);
        ctx.moveTo(1.3, -1.4);
        ctx.lineTo(1.1, 3.0);
        ctx.stroke();
        ctx.restore();
    }

    function drawReverseIcon(ctx, x, y, w, h, color) {
        if (!(w > 6 && h > 6)) return;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const halfW = Math.min(4.5, (w - 8) / 2);
        const offY = Math.min(2.6, (h - 8) / 3.5);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        // Top arrow -> right
        ctx.moveTo(cx - halfW, cy - offY);
        ctx.lineTo(cx + halfW, cy - offY);
        ctx.moveTo(cx + halfW - 2.3, cy - offY - 2.1);
        ctx.lineTo(cx + halfW, cy - offY);
        ctx.lineTo(cx + halfW - 2.3, cy - offY + 2.1);
        // Bottom arrow -> left
        ctx.moveTo(cx + halfW, cy + offY);
        ctx.lineTo(cx - halfW, cy + offY);
        ctx.moveTo(cx - halfW + 2.3, cy + offY - 2.1);
        ctx.lineTo(cx - halfW, cy + offY);
        ctx.lineTo(cx - halfW + 2.3, cy + offY + 2.1);
        ctx.stroke();
        ctx.restore();
    }

    function isCardHoveredForReverse(r) {
        if (!isCardHoveredForClose(r)) return false;
        const mgr = (r && r._tvGroupMgr) || window.TradeUI;
        if (window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(mgr?.currentSymbol)) return false;
        const la = r && r._tvLineAdapter;
        if (!la || la._tvCardRole !== 'main' || la._tvMergedTargetId) return false;
        const t = la._tvGroupTicket != null ? String(la._tvGroupTicket) : '';
        if (!t || t === '__DRAFT__' || la._tvMixedBuySell) return false;
        if (mgr && mgr._pendingTargetConfirm) return false;
        if (mgr && mgr._hoveredOrderTicket != null && String(mgr._hoveredOrderTicket) === t) return true;
        return Boolean(mgr && mgr._hoveredLineAdapter === la);
    }

    function _formatConsolidatedPnl(val, cSymOverride = null) {
        const cSym = cSymOverride || ((window.TradeUI && typeof window.TradeUI._getCurrencySymbol === 'function') ? window.TradeUI._getCurrencySymbol() : '$');
        const n = Number(val || 0);
        const abs = Math.abs(n);
        const sign = n >= 0 ? '+' : '-';
        let numStr;
        if (abs >= 100) {
            numStr = Math.round(abs).toString();
        } else if (abs >= 10) {
            const r1 = Math.round(abs * 10) / 10;
            numStr = (Math.abs(r1 - Math.round(r1)) < 1e-6) ? Math.round(r1).toString() : r1.toFixed(1);
        } else {
            numStr = abs.toFixed(2);
        }
        return `${sign}${cSym}${numStr}`;
    }

    function _extractFontFamily(fontStr) {
        const s = String(fontStr || '').trim();
        const stripped = s.replace(/^(?:(?:bold|bolder|lighter|italic|oblique|normal|\d{3})\s+)*\d+(?:\.\d+)?(?:px|pt|em|rem)\s*/i, '').trim();
        return stripped || "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
    }

    function _getMixedCardRowLabels(mix) {
        if (!mix) return null;
        const bQty = `+${mix.buyLots}`;
        const sQty = `-${mix.sellLots}`;
        const bCnt = mix.buyCount || 0;
        const sCnt = mix.sellCount || 0;
        const totCnt = mix.count || (bCnt + sCnt);
        const fmtM = _formatConsolidatedPnl;
        const showBuyPnl = !mix.isPending && (mix.buyExec == null || mix.buyExec > 0);
        const showSellPnl = !mix.isPending && (mix.sellExec == null || mix.sellExec > 0);
        const totVal = mix.totalPnl != null ? Number(mix.totalPnl) : (Number(mix.buyPnl || 0) + Number(mix.sellPnl || 0));
        const showTotal = Boolean(showBuyPnl || showSellPnl);
        return {
            bQty,
            sQty,
            bTitle: `×${bCnt}`,
            sTitle: `×${sCnt}`,
            bPnl: showBuyPnl ? fmtM(mix.buyPnl) : '',
            sPnl: showSellPnl ? fmtM(mix.sellPnl) : '',
            bPnlCol: Number(mix.buyPnl || 0) >= 0 ? '#089981' : '#f23645',
            sPnlCol: Number(mix.sellPnl || 0) >= 0 ? '#089981' : '#f23645',
            sumCount: `×${totCnt}`,
            sumPnl: showTotal ? fmtM(totVal) : 'LIMIT',
            sumPnlCol: showTotal ? (totVal >= 0 ? '#089981' : '#f23645') : '#787b86',
            showTotal,
        };
    }

    function _drawMixedTwoLineLeftAndBody(ctx, { bx, by, bw, bh, xQty, qtyW, xBody, bodyW, top, h, rad, tipW, isOrder, isDark, mix, baseFont, qtyFont, squeezeTier = 0 }) {
        const ml = _getMixedCardRowLabels(mix);
        if (!ml) return;
        const centerY = top + h / 2;
        const bFont = baseFont || qtyFont || "700 11px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
        const qFont = qtyFont || bFont;
        const clipPath = () => isOrder ? buildChevronTagPath(ctx, bx, by, bw, bh, rad, tipW) : buildRoundRectPath(ctx, bx, by, bw, bh, [rad, rad, rad, rad]);

        if (qtyW > 0) {
            const padSide = squeezeTier >= 1 ? 8 : 12;
            ctx.save();
            ctx.font = qFont;
            const wB = ctx.measureText(ml.bQty).width + padSide;
            const wS = ctx.measureText(ml.sQty).width + padSide;
            ctx.restore();
            const splitX = xQty + Math.round(qtyW * (wB / Math.max(1, wB + wS)));
            const rightQtyW = Math.max(0, (xQty + qtyW) - splitX);

            ctx.save();
            clipPath();
            ctx.clip();
            ctx.fillStyle = '#2962ff';
            ctx.fillRect(xQty, by, Math.max(0, splitX - xQty), bh);
            ctx.fillStyle = '#f23645';
            ctx.fillRect(splitX, by, rightQtyW, bh);
            ctx.fillStyle = 'rgba(255,255,255,0.26)';
            ctx.fillRect(splitX - 0.5, by + 1, 1, Math.max(0, bh - 2));
            ctx.restore();

            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = qFont;
            ctx.fillStyle = '#ffffff';
            ctx.fillText(ml.bQty, xQty + (splitX - xQty) / 2, centerY + 0.5);
            ctx.fillText(ml.sQty, splitX + rightQtyW / 2, centerY + 0.5);
            ctx.restore();
        }
        if (bodyW > 0) {
            const xPad = xBody + (isOrder ? 4 : 6);
            const cntCol = isDark ? '#94a3b8' : '#787b86';

            ctx.save();
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.font = bFont;
            ctx.fillStyle = cntCol;
            ctx.fillText(ml.sumCount, xPad, centerY + 0.5);
            const wCnt = ctx.measureText(ml.sumCount).width;
            ctx.fillStyle = ml.sumPnlCol;
            ctx.fillText(ml.sumPnl, xPad + wCnt + 5, centerY + 0.5);
            ctx.restore();
        }
    }

    function _perfNow() {
        return (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
    }

    function _stepCardHoverAnim(mgr, la, targetHover) {
        if (!la) return targetHover ? 1 : 0;
        if (mgr && mgr._tvDisableHoverAnim) {
            la._tvHoverTarget = targetHover ? 1 : 0;
            la._tvHoverProg = la._tvHoverTarget;
            return la._tvHoverProg;
        }
        const tgt = targetHover ? 1 : 0;
        const now = _perfNow();
        if (la._tvHoverTarget !== tgt) {
            la._tvHoverTarget = tgt;
            la._tvHoverStartProg = Number.isFinite(la._tvHoverProg) ? la._tvHoverProg : 0;
            la._tvHoverStartAt = now;
            if (mgr && typeof requestAnimationFrame === 'function') {
                if (!mgr._tvHoverAnimatingSet) mgr._tvHoverAnimatingSet = new Set();
                mgr._tvHoverAnimatingSet.add(la);
                if (!mgr._tvHoverAnimRaf) {
                    const tickAnim = () => {
                        mgr._tvHoverAnimRaf = null;
                        const ts = _perfNow();
                        let anyActive = false;
                        for (const item of [...mgr._tvHoverAnimatingSet]) {
                            const elapsed = Math.max(0, ts - (item._tvHoverStartAt || ts));
                            const rawT = Math.min(1, elapsed / 135);
                            const ease = 1 - Math.pow(1 - rawT, 3);
                            const sp = Number.isFinite(item._tvHoverStartProg) ? item._tvHoverStartProg : 0;
                            item._tvHoverProg = sp + (item._tvHoverTarget - sp) * ease;
                            if (typeof mgr._forceLineRedraw === 'function') mgr._forceLineRedraw(item);
                            if (rawT < 1) {
                                anyActive = true;
                            } else {
                                item._tvHoverProg = item._tvHoverTarget;
                                mgr._tvHoverAnimatingSet.delete(item);
                            }
                        }
                        if (anyActive) {
                            mgr._tvHoverAnimRaf = requestAnimationFrame(tickAnim);
                        }
                    };
                    mgr._tvHoverAnimRaf = requestAnimationFrame(tickAnim);
                }
            } else {
                la._tvHoverProg = tgt;
            }
        }
        return Number.isFinite(la._tvHoverProg) ? la._tvHoverProg : tgt;
    }

    let _sharedMeasureCtx = null;
    function _getCardMeasureCtx() {
        if (_sharedMeasureCtx) return _sharedMeasureCtx;
        try {
            if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                const cv = document.createElement('canvas');
                if (cv && typeof cv.getContext === 'function') {
                    const ctx = cv.getContext('2d');
                    if (ctx) {
                        _sharedMeasureCtx = ctx;
                        return ctx;
                    }
                }
            }
        } catch (_) {}
        return { save() {}, restore() {}, font: '', measureText: (s) => ({ width: String(s || '').length * 6.2 }) };
    }

    function _computePredictedHoverBounds(ui, ad, paneW) {
        if (!ui || !ad || typeof ui._getLineCanvasHitMetrics !== 'function') return null;
        const m = ui._getLineCanvasHitMetrics(ad);
        const c = m && m.cache;
        if (!c || !Number.isFinite(c.left) || !Number.isFinite(c.right) || !Number.isFinite(c.top) || !Number.isFinite(c.bottom)) return null;
        const t = ad._tvGroupTicket != null ? String(ad._tvGroupTicket) : '';
        const isMain = ad._tvCardRole === 'main';
        const isDraft = t === '__DRAFT__';
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const effAvailW = (paneW > 0) ? paneW : ((m.pane && typeof m.pane.width === 'function' && Number(m.pane.width()) > 0) ? Number(m.pane.width()) : 1200);
        const pin = ad._tvBasePin;
        const unit = typeof ad.getLineLengthUnit === 'function' ? ad.getLineLengthUnit() : 'pixel';
        const lenVal = typeof ad.getLineLength === 'function' ? Number(ad.getLineLength()) : 16;
        const isLeft = pin ? Boolean(pin.isLeft) : Boolean(unit === 'pixel' && lenVal < 0);
        const coreW = (Number.isFinite(c._uiQtyW) && Number.isFinite(c._uiBodyW))
            ? (c._uiQtyW + c._uiBodyW + (isDraft && c._uiCloseW ? c._uiCloseW : 0))
            : (c.right - c.left);
        const baseL = (pin && Number.isFinite(pin.left)) ? pin.left : c.left;
        const baseR = (pin && Number.isFinite(pin.right)) ? pin.right : c.right;

        const pend = ui._pendingTargetConfirm;
        const isDragNow = Boolean(
            ui._isDraggingTargetLine
            || (ui._posDragSession && ui._posDragSession.activated)
            || ad._tvIsEntryDragging
        );
        const isCloseConf = Boolean(pend && (pend.actionType === 'close_position' || pend.actionType === 'cancel_order' || (pend.actionType !== 'edit_both' && pend.actionType !== 'edit_pending_order' && pend.nextPrice === 0)) && (pend.lineObj ? (pend.lineObj === ad || (pend.lineObj._line === ad._line)) : String(pend.ticket) === t));
        const isConfirmHidden = (() => {
            if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return false;
            const b = document.getElementById('tv-target-confirm-bar');
            const a = document.getElementById('tv-target-confirm-actions');
            if (!b && !a) return false;
            const bv = Boolean(b && b.style.display !== 'none' && b.style.visibility !== 'hidden');
            const av = Boolean(a && a.style.display !== 'none' && a.style.visibility !== 'hidden');
            return !bv && !av;
        })();
        const hasCloseCap = !isCloseConf && (typeof ad.isOnCancelCallbackPresent === 'function' ? Boolean(ad.isOnCancelCallbackPresent()) : (typeof ad.isOnCloseCallbackPresent === 'function' ? Boolean(ad.isOnCloseCallbackPresent()) : true));
        const hasRevCap = !isCloseConf && isMain && t !== '' && !isDraft && !ad._tvMixedBuySell && !pend;
        const fullCloseW = hasCloseCap ? 22 : 0;
        const fullRevW = hasRevCap ? 22 : 0;
        let fullSlotW = 0;
        if (!isCloseConf && !isDragNow && !isConfirmHidden && pend && pend._shiftRightPx > 0 && (pend._shiftLineObj === ad || (pend._shiftLineObj && pend._shiftLineObj._line === ad._line))) {
            fullSlotW = Number(pend._shiftRightPx) || 0;
        } else if (!isCloseConf && !isDragNow && !ad._tvMixedBuySell) {
            const spec = _buildCardHoverChips(_getCardMeasureCtx(), ui, ad, isDark);
            fullSlotW = spec && spec.totalW > 0 ? spec.totalW : 0;
        }
        const extraCore = isDraft ? fullRevW : (fullRevW + fullCloseW);
        const maxWing = isLeft
            ? Math.max(0, effAvailW - 6 - (baseL + coreW + extraCore))
            : Math.max(0, baseR - (coreW + extraCore) - 6);
        const clampedWing = fullSlotW > 0 ? Math.min(fullSlotW, maxWing >= 60 ? maxWing : Math.max(0, effAvailW - coreW - fullRevW - fullCloseW - 24)) : 0;
        const fullW = coreW + (isDraft ? fullRevW : (fullRevW + fullCloseW)) + clampedWing;

        let tLeft, tRight;
        if (isLeft) {
            tLeft = Math.max(6, Math.round(baseL));
            if (tLeft + fullW > effAvailW - 6) tLeft = Math.max(6, Math.round(effAvailW - 6 - fullW));
            tRight = tLeft + fullW;
        } else {
            tRight = Math.min(effAvailW - 6, Math.round(baseR));
            if (tRight - fullW < 6) tRight = Math.min(effAvailW - 6, Math.round(6 + fullW));
            tLeft = tRight - fullW;
        }
        const cy = Number.isFinite(m.y) ? Math.round(m.y) : Math.round((c.top + c.bottom) / 2);
        const expH = Math.max(24, Math.round(c.bottom - c.top));
        const tTop = Math.round(cy - (expH + 1) / 2);
        const tBottom = tTop + expH;
        c._tvTargetLeft = tLeft;
        c._tvTargetRight = tRight;
        c._tvTargetTop = tTop;
        c._tvTargetBottom = tBottom;
        return { left: tLeft, right: tRight, top: tTop, bottom: tBottom };
    }

    function _findEntryForAdapter(mgr, la) {
        if (!mgr || !la || typeof mgr._getAllChartGroupEntries !== 'function') return null;
        const t = la._tvGroupTicket != null ? String(la._tvGroupTicket) : '';
        if (t) {
            for (const [k, d] of mgr._getAllChartGroupEntries()) {
                if (d && !d.destroyed && String(k) === t) return [k, d];
            }
        }
        for (const [k, d] of mgr._getAllChartGroupEntries()) {
            if (!d || d.destroyed) continue;
            if (d.posLine === la || d.line === la || d.tpLine === la || d.slLine === la || d.dynSlLine === la) {
                return [k, d];
            }
        }
        return null;
    }

    function _buildCardHoverChips(ctx, mgr, la, isDark, opts = {}) {
        if (!ctx || !mgr || !la) return { chips: [], totalW: 0, alwaysW: 0, hasAlwaysVisible: false };
        const alwaysOnly = Boolean(opts && opts.alwaysOnly);
        const pair = _findEntryForAdapter(mgr, la);
        if (!pair) return { chips: [], totalW: 0, alwaysW: 0, hasAlwaysVisible: false };
        const [ticket, data] = pair;
        const isPend = Boolean(data.isPendingOrderData && data.ord);
        const ord = isPend ? data.ord : null;
        const pos = !isPend ? data.pos : null;
        const subj = ord || pos;
        if (!subj) return { chips: [], totalW: 0, alwaysW: 0, hasAlwaysVisible: false };

        const sym = subj.symbol || mgr.currentSymbol || '';
        const dec = typeof mgr._getSymbolDecimals === 'function' ? mgr._getSymbolDecimals(sym) : 2;
        const role = (la === data.tpLine) ? 'tp' : ((la === data.slLine) ? 'sl' : ((la === data.dynSlLine) ? 'dyn' : (la._tvCardRole || 'main')));
        const chipFont = "700 10px -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', Roboto, sans-serif";
        ctx.save();
        ctx.font = chipFont;
        const measureChip = (text, hasIcon) => Math.ceil(ctx.measureText(text).width) + (hasIcon ? 11 : 0) + 11;

        const chips = [];
        if ((role === 'tp' || role === 'sl') && data.isMergedTargetEntry && data.mergedTarget) {
            const mt = data.mergedTarget;
            const poolSum = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
                ? window.TradingEngine.getExitPoolSummary(mt.symbol || sym)
                : null;
            const freeLots = poolSum && poolSum[role] ? Math.max(0, Math.round(Number(poolSum[role].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
            if (freeLots > 1e-6) {
                const freeTxt = `+${Number.isInteger(freeLots) ? freeLots : Number(freeLots.toFixed(4))}`;
                chips.push({
                    kind: 'pool_add',
                    mtId: String(mt.id),
                    role,
                    freeLots,
                    ticket: String(ticket),
                    label: freeTxt,
                    col: '#7c3aed',
                    isSet: false,
                    alwaysVisible: true,
                    w: measureChip(freeTxt, false)
                });
            }
        }
        if (alwaysOnly) {
            ctx.restore();
            if (!chips.length) return { chips: [], totalW: 0, alwaysW: 0, hasAlwaysVisible: false };
            const gap = 4;
            const padX = 5;
            const alwaysW = padX * 2 + chips.reduce((s, ch) => s + ch.w, 0) + gap * (chips.length - 1);
            return { chips, totalW: alwaysW, alwaysW, hasAlwaysVisible: true, gap, padX, font: chipFont };
        }
        if (role === 'main') {
            const effOrdSl = ord ? Number((typeof mgr._getEffectiveTargetPrice === 'function' ? mgr._getEffectiveTargetPrice(ord, 'sl') : ord.sl) || 0) : 0;
            const effSl = ord
                ? Number((data.pendingSlPrice != null ? data.pendingSlPrice : effOrdSl) || 0)
                : (typeof mgr._getEffectiveTargetPrice === 'function' ? Number(mgr._getEffectiveTargetPrice(pos, 'sl') || 0) : Number((pos && pos.sl) || 0));
            const sMode = ord
                ? (mgr._getPendingOrderTargetMode ? mgr._getPendingOrderTargetMode(ord, 'sl') : 'mt5')
                : (mgr._getTargetStealthMode ? mgr._getTargetStealthMode(pos, 'sl') : 'mt5');
            const hasSl = effSl > 0;
            const slPrefix = sMode === 'gapped' ? '! ' : (sMode === 'armed' ? 'Arm ' : '');
            const slLabel = hasSl ? `SL ${slPrefix}${effSl.toFixed(dec)}` : '+SL';
            chips.push({ kind: 'sl', ticket: String(ticket), label: slLabel, col: '#f97316', isSet: hasSl, stealth: Boolean(hasSl && sMode === 'hidden'), w: measureChip(slLabel, hasSl && sMode === 'hidden') });

            const effOrdTp = ord ? Number((typeof mgr._getEffectiveTargetPrice === 'function' ? mgr._getEffectiveTargetPrice(ord, 'tp') : ord.tp) || 0) : 0;
            const effTp = ord
                ? Number((data.pendingTpPrice != null ? data.pendingTpPrice : effOrdTp) || 0)
                : (typeof mgr._getEffectiveTargetPrice === 'function' ? Number(mgr._getEffectiveTargetPrice(pos, 'tp') || 0) : Number((pos && pos.tp) || 0));
            const tMode = ord
                ? (mgr._getPendingOrderTargetMode ? mgr._getPendingOrderTargetMode(ord, 'tp') : 'mt5')
                : (mgr._getTargetStealthMode ? mgr._getTargetStealthMode(pos, 'tp') : 'mt5');
            const hasTp = effTp > 0;
            const tpPrefix = tMode === 'armed' ? 'Arm ' : '';
            const tpLabel = hasTp ? `TP ${tpPrefix}${effTp.toFixed(dec)}` : '+TP';
            chips.push({ kind: 'tp', ticket: String(ticket), label: tpLabel, col: '#089981', isSet: hasTp, stealth: Boolean(hasTp && tMode === 'hidden'), w: measureChip(tpLabel, hasTp && tMode === 'hidden') });

            const dynSubj = (isPend && typeof mgr._asPositionLikeForOrd === 'function') ? mgr._asPositionLikeForOrd(ord) : subj;
            const dynRule = typeof mgr._getDynamicSlRuleForPos === 'function' ? mgr._getDynamicSlRuleForPos(dynSubj) : null;
            const dynPx = data.pendingDynSlPrice > 0
                ? Number(data.pendingDynSlPrice)
                : Number((dynRule && (dynRule.state === 'awaiting_exit_price' && Number(dynRule.resolved_exit_price) > 0 ? dynRule.resolved_exit_price : dynRule.trigger_price)) || 0);
            const hasDyn = Boolean(dynRule && dynPx > 0);
            const tfLbl = (dynRule && dynRule.timeframe && mgr._formatDynTfLabel) ? mgr._formatDynTfLabel(dynRule.timeframe) : 'Dyn';
            const dynLabel = hasDyn ? `${tfLbl} ${dynPx.toFixed(dec)}` : '+Dyn';
            chips.push({ kind: 'dyn_sl', ticket: String(ticket), label: dynLabel, col: '#8b5cf6', isSet: hasDyn, bolt: true, stealth: Boolean(hasDyn && dynRule && dynRule.stealth), w: measureChip(dynLabel, true) });
        } else if (role === 'tp' || role === 'sl') {
            const isTpR = role === 'tp';
            const colR = isTpR ? '#089981' : '#f97316';
            const pxR = isTpR
                ? (data.pendingTpPrice > 0 ? Number(data.pendingTpPrice) : (ord ? Number(ord.tp || 0) : Number(mgr._getEffectiveTargetPrice ? mgr._getEffectiveTargetPrice(pos, 'tp') : (pos && pos.tp) || 0)))
                : (data.pendingSlPrice > 0 ? Number(data.pendingSlPrice) : (ord ? Number(ord.sl || 0) : Number(mgr._getEffectiveTargetPrice ? mgr._getEffectiveTargetPrice(pos, 'sl') : (pos && pos.sl) || 0)));
            const modeR = ord
                ? (mgr._getPendingOrderTargetMode ? mgr._getPendingOrderTargetMode(ord, role) : 'mt5')
                : (mgr._getTargetStealthMode ? mgr._getTargetStealthMode(pos, role) : 'mt5');
            const rrObj = (typeof mgr._computeRRGuideTargets === 'function' && pxR > 0)
                ? mgr._computeRRGuideTargets((isPend && mgr._asPositionLikeForOrd) ? mgr._asPositionLikeForOrd(ord) : pos, data, role, pxR)
                : null;
            const rrTxt = (rrObj && Number.isFinite(rrObj.liveRatio) && rrObj.liveRatio > 0) ? ` · ${rrObj.liveRatio.toFixed(1)}x` : '';
            const lbl = `${isTpR ? 'TP' : 'SL'}${pxR > 0 ? ` ${pxR.toFixed(dec)}` : ''}${rrTxt}`;
            chips.push({ kind: role, ticket: String(ticket), label: lbl, col: colR, isSet: true, stealth: modeR === 'hidden', w: measureChip(lbl, modeR === 'hidden') });
            if (data.isMergedTargetEntry && data.mergedTarget) {
                chips.push({ kind: 'pool_manage', mtId: String(data.mergedTarget.id), role, ticket: String(ticket), label: 'Manage', col: '#7c3aed', isSet: false, w: measureChip('Manage', false) });
            } else if (!isPend && pos && window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(sym)) {
                chips.push({ kind: 'to_pool', role, ticket: String(ticket), symbol: sym, accountId: pos.account_id || null, label: 'Pool', col: '#7c3aed', isSet: false, w: measureChip('Pool', false) });
            } else if (isPend && ord && ord.reduceOnly && (ord.netExitRole === 'tp' || ord.netExitRole === 'sl') && window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(sym)) {
                chips.push({ kind: 'to_pool', role: ord.netExitRole, ticket: String(ticket), orderTicket: String(ord.ticket || ticket), symbol: sym, accountId: ord.account_id || null, label: 'Pool', col: '#7c3aed', isSet: false, w: measureChip('Pool', false) });
            }
        } else if (role === 'dyn') {
            const dynSubj = (isPend && typeof mgr._asPositionLikeForOrd === 'function') ? mgr._asPositionLikeForOrd(ord) : subj;
            const dynRule = typeof mgr._getDynamicSlRuleForPos === 'function' ? mgr._getDynamicSlRuleForPos(dynSubj) : null;
            const dynPx = data.pendingDynSlPrice > 0
                ? Number(data.pendingDynSlPrice)
                : Number((dynRule && (dynRule.state === 'awaiting_exit_price' && Number(dynRule.resolved_exit_price) > 0 ? dynRule.resolved_exit_price : dynRule.trigger_price)) || 0);
            const tfLbl = (dynRule && dynRule.timeframe && mgr._formatDynTfLabel) ? mgr._formatDynTfLabel(dynRule.timeframe) : 'Dyn';
            const lbl = `${tfLbl}${dynPx > 0 ? ` ${dynPx.toFixed(dec)}` : ''}`;
            chips.push({ kind: 'dyn_sl', ticket: String(ticket), label: lbl, col: '#8b5cf6', isSet: true, bolt: true, stealth: Boolean(dynRule && dynRule.stealth), w: measureChip(lbl, true) });
        }
        ctx.restore();
        if (!chips.length) return { chips: [], totalW: 0, alwaysW: 0, hasAlwaysVisible: false };
        const gap = 4;
        const padX = 5;
        const totalW = padX * 2 + chips.reduce((s, ch) => s + ch.w, 0) + gap * (chips.length - 1);
        const alwaysChips = chips.filter(ch => ch && ch.alwaysVisible);
        const alwaysW = alwaysChips.length
            ? (padX * 2 + alwaysChips.reduce((s, ch) => s + ch.w, 0) + gap * (alwaysChips.length - 1))
            : 0;
        return { chips, totalW, alwaysW, hasAlwaysVisible: alwaysChips.length > 0, gap, padX, font: chipFont };
    }

    function _drawCardHoverChips(ctx, wingX, top, h, availW, spec, isDark, alpha, chipHitsOut) {
        if (!spec || !spec.chips || !spec.chips.length || !(availW > 12)) return;
        const hoverAlpha = Number.isFinite(alpha) ? alpha : 0;
        const pillH = Math.min(16, Math.max(12, h - 8));
        const pillY = top + (h - pillH) / 2;
        const midY = top + h / 2;
        let cx = wingX + (spec.padX || 5);
        const maxRight = wingX + availW - 2;
        ctx.save();
        const baseAlpha = ctx.globalAlpha;
        ctx.beginPath();
        ctx.rect(wingX, top, availW, h);
        ctx.clip();
        ctx.font = spec.font;
        ctx.textBaseline = 'middle';
        for (const ch of spec.chips) {
            const chipAlpha = ch.alwaysVisible ? 1 : hoverAlpha;
            if (!(chipAlpha > 0.02)) continue;
            if (cx + ch.w > maxRight + 2) break;
            ctx.save();
            ctx.globalAlpha = baseAlpha * chipAlpha;
            const r = 4;
            buildRoundRectPath(ctx, cx + 0.5, pillY + 0.5, ch.w - 1, pillH - 1, [r, r, r, r]);
            if (ch.isSet) {
                ctx.fillStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.045)';
                ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)';
            } else {
                const rgb = ch.col === '#089981' ? '8,153,129' : (ch.col === '#7c3aed' ? '124,58,237' : (ch.col === '#8b5cf6' ? '139,92,246' : '249,115,22'));
                ctx.fillStyle = `rgba(${rgb},${isDark ? 0.18 : 0.12})`;
                ctx.strokeStyle = `rgba(${rgb},${isDark ? 0.55 : 0.48})`;
            }
            ctx.lineWidth = 1;
            ctx.fill();
            ctx.stroke();

            let tx = cx + 5.5;
            if (ch.bolt) {
                // Minimal crisp lightning glyph
                ctx.save();
                ctx.fillStyle = ch.col;
                ctx.beginPath();
                ctx.moveTo(tx + 4.8, midY - 4.5);
                ctx.lineTo(tx + 0.6, midY + 0.4);
                ctx.lineTo(tx + 3.6, midY + 0.4);
                ctx.lineTo(tx + 2.4, midY + 4.5);
                ctx.lineTo(tx + 6.8, midY - 0.5);
                ctx.lineTo(tx + 3.8, midY - 0.5);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
                tx += 9;
            } else if (ch.stealth) {
                ctx.save();
                ctx.fillStyle = '#0d9488';
                ctx.beginPath();
                ctx.arc(tx + 3, midY, 2.4, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
                tx += 8;
            }
            ctx.textAlign = 'left';
            ctx.fillStyle = ch.isSet ? (isDark ? '#e2e8f0' : '#1e293b') : ch.col;
            if (ch.isSet) {
                const spIdx = ch.label.indexOf(' ');
                if (spIdx > 0 && !ch.bolt) {
                    const kw = ch.label.slice(0, spIdx);
                    const rest = ch.label.slice(spIdx);
                    ctx.fillStyle = ch.col;
                    ctx.fillText(kw, tx, midY + 0.5);
                    tx += ctx.measureText(kw).width;
                    ctx.fillStyle = isDark ? '#e2e8f0' : '#1e293b';
                    ctx.fillText(rest, tx, midY + 0.5);
                } else {
                    ctx.fillText(ch.label, tx, midY + 0.5);
                }
            } else {
                ctx.fillText(ch.label, tx, midY + 0.5);
            }
            ctx.restore();
            if (Array.isArray(chipHitsOut)) {
                chipHitsOut.push({ field: ch.kind, kind: ch.kind, isSet: Boolean(ch.isSet), ticket: ch.ticket, orderTicket: ch.orderTicket || null, symbol: ch.symbol || null, accountId: ch.accountId || null, mtId: ch.mtId || null, role: ch.role || null, freeLots: Number(ch.freeLots || 0), x1: cx, x2: cx + ch.w, y1: top, y2: top + h });
            }
            cx += ch.w + (spec.gap || 4);
        }
        ctx.restore();
    }

    function patchRoundedCardRenderer(r) {
        if (!r) return false;
        const isOrder = typeof r._drawCancelButton === 'function';
        const isCardDragActive = (mgr, la) => Boolean(
            mgr && (
                mgr._isDraggingTargetLine
                || (mgr._posDragSession && mgr._posDragSession.activated)
                || (la && la._tvIsEntryDragging)
            )
        );
        const isConfirmDomHidden = () => {
            if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return false;
            const b = document.getElementById('tv-target-confirm-bar');
            const a = document.getElementById('tv-target-confirm-actions');
            if (!b && !a) return false;
            const bv = Boolean(b && b.style.display !== 'none' && b.style.visibility !== 'hidden');
            const av = Boolean(a && a.style.display !== 'none' && a.style.visibility !== 'hidden');
            return !bv && !av;
        };
        const isEditExpanded = (rndr) => {
            const la = rndr && rndr._tvLineAdapter;
            const mgr = (rndr && rndr._tvGroupMgr) || window.TradeUI;
            const pend = mgr && mgr._pendingTargetConfirm;
            if (isCardDragActive(mgr, la) || isConfirmDomHidden()) return false;
            return Boolean(
                la && pend &&
                pend.actionType !== 'close_position' &&
                pend.actionType !== 'cancel_order' &&
                pend.nextPrice !== 0 &&
                (pend.lineObj === la || pend._shiftLineObj === la || (pend.data && pend.data.line === la && (pend.actionType === 'edit_both' || pend.actionType === 'edit_pending_order')))
            );
        };
        const isHoverExpanded = (rndr) => {
            if (isEditExpanded(rndr)) return true;
            const la = rndr && rndr._tvLineAdapter;
            const mgr = (rndr && rndr._tvGroupMgr) || window.TradeUI;
            if (!la || !mgr) return false;
            const pkOpen = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            if (pkOpen && pkOpen.style.display !== 'none' && mgr._activeClusterSelection) return false;
            if (mgr._hoveredLineTarget && mgr._hoveredLineTarget.lineObj === la) return true;
            if (mgr._hoveredLineAdapter === la) return true;
            if (mgr._hoveredOrderTicket != null && String(la._tvGroupTicket) === String(mgr._hoveredOrderTicket) && la._tvCardRole === 'main') return true;
            return false;
        };
        const getHoverProg = (rndr) => {
            if (isEditExpanded(rndr)) return 1;
            const la = rndr && rndr._tvLineAdapter;
            const active = isHoverExpanded(rndr);
            if (!la) return active ? 1 : 0;
            if (Number.isFinite(la._tvHoverProg)) return la._tvHoverProg;
            return active ? 1 : 0;
        };
        const getEffBodyFont = (rndr, la) => {
            const base = (rndr && rndr._adapter && rndr._adapter.getBodyFont && rndr._adapter.getBodyFont()) || 'bold 11px Verdana';
            if (getHoverProg(rndr) >= 0.45) {
                return (la && la._tvOrigBodyFont) || (base.includes('9px') ? base.replace('9px', '10.5px') : base);
            }
            return base;
        };
        const getEffQtyFont = (rndr, la) => {
            const base = (rndr && rndr._adapter && rndr._adapter.getQuantityFont && rndr._adapter.getQuantityFont()) || 'bold 11px Verdana';
            if (getHoverProg(rndr) >= 0.45) {
                return (la && la._tvOrigQtyFont) || (base.includes('9px') ? base.replace('9px', '10.5px') : base);
            }
            return base;
        };
        if (typeof r._height === 'function' && !r._tvPatchedCompactSize) {
            const oH = r._height, oB = r._bodyWidth, oQ = r._quantityWidth;
            const measure = (ctx, f, t) => { ctx.save(); ctx.font = f; const w = ctx.measureText(t).width; ctx.restore(); return w; };
            r._tvPatchedCompactSize = true;
            r._height = function () {
                const la = this._tvLineAdapter;
                const tier = (la && la._tvSqueezeTier) || 0;
                const isCmp = Boolean(la && la._tvCompactTarget);
                const baseH = tier >= 2 ? 14 : (tier === 1 ? 15 : (isCmp ? 16 : (Number(oH.apply(this, arguments)) || 20)));
                const expH = Math.max(24, Number(oH.apply(this, arguments)) || 24);
                const prog = getHoverProg(this);
                if (prog <= 0.005) return baseH;
                if (prog >= 0.995) return expH;
                return Math.round(baseH + (expH - baseH) * prog);
            };
            if (oB) r._bodyWidth = function (c) {
                const la = this._tvLineAdapter;
                const prog = getHoverProg(this);
                const hovActive = isHoverExpanded(this) || prog > 0.01;
                const computeRawBodyW = () => {
                    if (la && la._tvMixedBuySell) {
                        const ml = _getMixedCardRowLabels(la._tvMixedBuySell);
                        const bFont = this._adapter?.getBodyFont?.() || this._adapter?.getQuantityFont?.();
                        const tierM = (la._tvSqueezeTier || 0);
                        const wCnt = measure(c, bFont, ml.sumCount);
                        const wTot = measure(c, bFont, ml.sumPnl);
                        return Math.round((tierM >= 1 ? 10 : 14) + wCnt + 5 + wTot + (isOrder ? 4 : 0));
                    }
                    const tier = (la && la._tvSqueezeTier) || 0;
                    const isCmp = Boolean(la && la._tvCompactTarget);
                    const t = this._adapter?.getText?.() || '';
                    if (!t) return 0;
                    const effFont = getEffBodyFont(this, la);
                    if (isOrder) {
                        const pad = (prog >= 0.45 || (!isCmp && tier === 0)) ? 14 : (tier >= 2 ? 9 : (tier === 1 ? 11 : 13));
                        return Math.round(pad + measure(c, effFont, t));
                    }
                    if (prog >= 0.45 || (!isCmp && tier === 0)) return oB.apply(this, arguments);
                    const pad = tier >= 2 ? 9 : (tier === 1 ? 11 : 14);
                    return Math.round(pad + measure(c, effFont, t));
                };
                const rawB = computeRawBodyW();
                if (la && hovActive) {
                    if (!(la._tvHoveredBodyW >= rawB)) la._tvHoveredBodyW = rawB;
                    return la._tvHoveredBodyW;
                }
                if (la) la._tvHoveredBodyW = null;
                return rawB;
            };
            if (oQ) r._quantityWidth = function (c) {
                const la = this._tvLineAdapter;
                const prog = getHoverProg(this);
                const hovActive = isHoverExpanded(this) || prog > 0.01;
                const computeRawQtyW = () => {
                    if (la && la._tvMixedBuySell) {
                        const tierM = (la._tvSqueezeTier || 0);
                        const qFont = this._adapter?.getQuantityFont?.() || this._adapter?.getBodyFont?.();
                        const padSide = tierM >= 1 ? 8 : 12;
                        const wB = measure(c, qFont, `+${la._tvMixedBuySell.buyLots}`) + padSide;
                        const wS = measure(c, qFont, `-${la._tvMixedBuySell.sellLots}`) + padSide;
                        return Math.round(wB + wS);
                    }
                    const tier = (la && la._tvSqueezeTier) || 0;
                    const isCmp = Boolean(la && la._tvCompactTarget);
                    const q = this._getQuantity?.() || '';
                    if (!q) return 0;
                    if (!isCmp && tier === 0) return oQ.apply(this, arguments);
                    const effFont = getEffQtyFont(this, la);
                    if (prog >= 0.45) {
                        const measuredQ = Math.round(10 + measure(c, effFont, q));
                        return Math.max(24, measuredQ);
                    }
                    const pad = tier >= 2 ? 5 : (tier === 1 ? 6 : 8);
                    return Math.round(Math.max(this._height(), pad + measure(c, effFont, q)));
                };
                const rawQ = computeRawQtyW();
                if (la && hovActive) {
                    if (!(la._tvHoveredQtyW >= rawQ)) la._tvHoveredQtyW = rawQ;
                    return la._tvHoveredQtyW;
                }
                if (la) la._tvHoveredQtyW = null;
                return rawQ;
            };
        }
        if (r._tvPatchedRoundedCard) return false;
        r._tvPatchedRoundedCard = true;
        r._tvSs2Layout = true;
        const isPendingDestructiveTarget = (pend) => Boolean(
            pend && (
                pend.actionType === 'close_position' ||
                pend.actionType === 'cancel_order' ||
                (pend.actionType !== 'edit_both' && pend.actionType !== 'edit_pending_order' && pend.nextPrice === 0)
            )
        );
        const isCloseConfirmTarget = (rndr) => {
            const mgr = (rndr && rndr._tvGroupMgr) || window.TradeUI;
            const la = rndr && rndr._tvLineAdapter;
            const pend = mgr && mgr._pendingTargetConfirm;
            if (!pend || !la || !isPendingDestructiveTarget(pend)) return false;
            if (pend.actionType === 'close_position' || pend.actionType === 'cancel_order') {
                return String(pend.ticket) === String(la._tvGroupTicket);
            }
            return pend.lineObj ? (pend.lineObj === la) : (String(pend.ticket) === String(la._tvGroupTicket));
        };
        if (typeof r._cancelButtonWidth === 'function' && !r._tvOrigCancelWidth) {
            r._tvOrigCancelWidth = r._cancelButtonWidth;
            r._cancelButtonWidth = function () {
                if (!this._adapter?.isOnCancelCallbackPresent?.()) return 0;
                if (isCloseConfirmTarget(this)) return 0;
                const la = this._tvLineAdapter;
                const mgr = (this && this._tvGroupMgr) || window.TradeUI;
                const pend = mgr && mgr._pendingTargetConfirm;
                if (la && (la._tvCardRole === 'tp' || la._tvCardRole === 'sl' || la._tvCardRole === 'dyn')
                    && pend && pend.status === 'idle' && pend.lineObj === la && pend._shiftRightPx > 0) {
                    return 0;
                }
                const isDraft = Boolean(la && String(la._tvGroupTicket) === '__DRAFT__');
                if (isDraft) return 22;
                const prog = getHoverProg(this);
                if (!isCardHoveredForClose(this) && prog <= 0.01) return 0;
                return Math.round(22 * Math.max(isCardHoveredForClose(this) ? 0.01 : 0, prog));
            };
        }
        if (typeof r._closeButtonWidth === 'function' && !r._tvOrigCloseWidth) {
            r._tvOrigCloseWidth = r._closeButtonWidth;
            r._closeButtonWidth = function () {
                if (!this._adapter?.isOnCloseCallbackPresent?.()) return 0;
                if (isCloseConfirmTarget(this)) return 0;
                const prog = getHoverProg(this);
                if (!isCardHoveredForClose(this) && prog <= 0.01) return 0;
                return Math.round(22 * Math.max(isCardHoveredForClose(this) ? 0.01 : 0, prog));
            };
        }
        if (!r._tvPatchedRevWidth) {
            r._tvPatchedRevWidth = true;
            r._reverseButtonWidth = function () {
                if (isCloseConfirmTarget(this)) {
                    this._tvLastHadRev = false;
                    return 0;
                }
                const prog = getHoverProg(this);
                if (!isCardHoveredForReverse(this) && !(this._tvLastHadRev && prog > 0.01)) return 0;
                return Math.round(22 * prog);
            };
        }
        if (typeof r._drawImpl === 'function' && !r._tvOrigDrawImpl) {
            r._tvOrigDrawImpl = r._drawImpl;
            r._drawImpl = function (target) {
                if (!this._data || !this._data.points || this._data.points.length < 1) return;
                const ctx = target.context;
                const availW = (target.mediaSize && Number.isFinite(target.mediaSize.width))
                    ? target.mediaSize.width
                    : Number(this._data.width || 0);
                if (!(availW > 0)) return;
                const la = this._adapter;
                const mgrDraw = this._tvGroupMgr || window.TradeUI;
                const pendDraw = mgrDraw && mgrDraw._pendingTargetConfirm;
                const laDraw = this._tvLineAdapter;
                const isCloseConfirmCard = Boolean(
                    pendDraw &&
                    laDraw &&
                    isPendingDestructiveTarget(pendDraw) &&
                    ((pendDraw.actionType === 'close_position' || pendDraw.actionType === 'cancel_order')
                        ? String(pendDraw.ticket) === String(laDraw._tvGroupTicket)
                        : (pendDraw.lineObj ? (pendDraw.lineObj === laDraw) : (String(pendDraw.ticket) === String(laDraw._tvGroupTicket))))
                );
                const hoverActiveNow = isHoverExpanded(this);
                const hoverT = isEditExpanded(this) ? 1 : _stepCardHoverAnim(mgrDraw, laDraw, hoverActiveNow);
                const revActiveNow = !isCloseConfirmCard && isCardHoveredForReverse(this);
                if (isCloseConfirmCard) this._tvLastHadRev = false;
                else if (revActiveNow) this._tvLastHadRev = true;
                else if (hoverT <= 0.01) this._tvLastHadRev = false;
                const h = this._height();
                const qtyW = this._quantityWidth(ctx);
                const bodyW = this._bodyWidth(ctx);
                const revW = (typeof this._reverseButtonWidth === 'function') ? this._reverseButtonWidth(ctx) : 0;
                const closeW = isOrder ? this._cancelButtonWidth() : this._closeButtonWidth();
                const lenUnitDraw = la && typeof la.getLineLengthUnit === 'function' ? la.getLineLengthUnit() : 'pixel';
                const lenValDraw = la && typeof la.getLineLength === 'function' ? Number(la.getLineLength()) : 16;
                const isLeftCard = Boolean(lenUnitDraw === 'pixel' && lenValDraw < 0);
                const isDraftCard = Boolean(laDraw && String(laDraw._tvGroupTicket) === '__DRAFT__');
                const isDarkCardAll = Boolean(mgrDraw && mgrDraw.getTheme && mgrDraw.getTheme().isDark);
                let targetEditSlotW = 0;
                let chipsSpec = null;
                let slotSide = isLeftCard ? 'after_body' : 'left_of_qty';
                const dragActiveDraw = isCardDragActive(mgrDraw, laDraw);
                const confirmDomHiddenDraw = isConfirmDomHidden();
                if (!isCloseConfirmCard && !dragActiveDraw && !confirmDomHiddenDraw && pendDraw && pendDraw._shiftRightPx > 0 && laDraw && (pendDraw._shiftLineObj === laDraw || (pendDraw._shiftLineObj && pendDraw._shiftLineObj._line === la))) {
                    targetEditSlotW = Number(pendDraw._shiftRightPx) || 0;
                } else if (!isCloseConfirmCard && !dragActiveDraw && !(laDraw && laDraw._tvMixedBuySell)) {
                    if (hoverActiveNow || hoverT > 0.01) {
                        chipsSpec = _buildCardHoverChips(ctx, mgrDraw, laDraw, isDarkCardAll);
                    } else if (laDraw && laDraw._tvMergedTargetId) {
                        chipsSpec = _buildCardHoverChips(ctx, mgrDraw, laDraw, isDarkCardAll, { alwaysOnly: true });
                    }
                }

                // Determine unhovered core draggable block width and anchor position so [Qty | Body] never shifts horizontally on hover/expand
                const coreW = isDraftCard ? (qtyW + bodyW + closeW) : (qtyW + bodyW);
                const specAlwaysW = (chipsSpec && Number(chipsSpec.alwaysW) > 0) ? Number(chipsSpec.alwaysW) : 0;
                const specHoverOnlyW = Math.max(0, (chipsSpec ? Number(chipsSpec.totalW || 0) : 0) - specAlwaysW);
                const isUnhoveredBase = (targetEditSlotW === 0) && (specHoverOnlyW === 0) && (revW === 0) && (isDraftCard || closeW === 0) && hoverT <= 0.01 && !(laDraw && laDraw._tvMixedBuySell);
                let pinRec = laDraw && laDraw._tvBasePin;
                const pinValid = Boolean(
                    pinRec &&
                    pinRec.availW === availW &&
                    pinRec.isLeft === isLeftCard &&
                    pinRec.len === lenValDraw &&
                    pinRec.unit === lenUnitDraw &&
                    pinRec.isDraft === isDraftCard
                );
                if (isUnhoveredBase || !pinValid) {
                    const baseLoc = computeOrderLineLoc(la, availW, coreW);
                    pinRec = {
                        isLeft: isLeftCard,
                        isDraft: isDraftCard,
                        availW,
                        len: lenValDraw,
                        unit: lenUnitDraw,
                        left: baseLoc.left,
                        right: baseLoc.right,
                        coreW
                    };
                    if (laDraw && isUnhoveredBase) laDraw._tvBasePin = pinRec;
                }

                const maxExpandSpace = isLeftCard
                    ? Math.max(0, availW - 6 - (pinRec.left + qtyW + bodyW + revW + closeW))
                    : Math.max(0, pinRec.right - (coreW + (isDraftCard ? revW : (revW + closeW))) - 6);
                const fallbackMaxSlot = Math.max(0, availW - (qtyW + bodyW + revW + closeW) - 24);
                const slotCap = maxExpandSpace >= 60 ? maxExpandSpace : fallbackMaxSlot;
                const rawTargetWingW = targetEditSlotW > 0 ? targetEditSlotW : (chipsSpec ? chipsSpec.totalW : 0);
                const clampedWingW = rawTargetWingW > 0 ? Math.min(rawTargetWingW, slotCap) : 0;
                const alwaysWingW = (!(targetEditSlotW > 0) && specAlwaysW > 0) ? Math.min(specAlwaysW, slotCap) : 0;
                const slotW = targetEditSlotW > 0 ? clampedWingW : Math.round(alwaysWingW + Math.max(0, clampedWingW - alwaysWingW) * hoverT);
                if (laDraw) laDraw._tvAppliedSlotPx = targetEditSlotW > 0 ? slotW : 0;
                const totalW = qtyW + bodyW + revW + closeW + slotW;
                if (!(totalW > 0)) return;

                // Scroll fade applies ONLY on mobile/touch (never dim order cards on desktop) & unhovered solid main line translucency
                const scrollAlpha = (mgrDraw && mgrDraw._tvChartScrolling && mgrDraw._tvChartScrollMobile) ? 0.24 : 1;
                const laT = laDraw && laDraw._tvGroupTicket != null ? String(laDraw._tvGroupTicket) : '';
                const isCardHoveredActive = Boolean(
                    laT && mgrDraw && (
                        String(mgrDraw._hoveredOrderTicket ?? '') === laT
                        || String(mgrDraw._draggingTargetTicket ?? '') === laT
                        || (mgrDraw._pendingTargetConfirm && String(mgrDraw._pendingTargetConfirm.ticket) === laT)
                        || (mgrDraw._posDragSession && mgrDraw._posDragSession.pos && String(mgrDraw._posDragSession.pos.ticket) === laT)
                    )
                );
                const isMainSolidPosLine = Boolean(!isOrder && laDraw && laDraw._tvCardRole === 'main' && !laDraw._tvIsEntryLine);
                const lineStrokeAlpha = (isMainSolidPosLine && !isCardHoveredActive) ? 0.36 : 1;
                this._tvMainSolidLineAlpha = lineStrokeAlpha;
                this._tvLastScrollAlpha = scrollAlpha;
                const drawLinesStyled = () => {
                    const glowMode = laDraw && laDraw._tvGlowMode;
                    if (lineStrokeAlpha < 1 || glowMode) {
                        ctx.save();
                        if (lineStrokeAlpha < 1) ctx.globalAlpha *= lineStrokeAlpha;
                        if (glowMode === 'gapped') {
                            ctx.shadowColor = 'rgba(239, 68, 68, 0.92)';
                            ctx.shadowBlur = 12;
                            this._drawLines(ctx, left, right, centerY, availW);
                            ctx.shadowBlur = 5;
                        } else if (glowMode === 'armed') {
                            ctx.shadowColor = 'rgba(16, 185, 129, 0.80)';
                            ctx.shadowBlur = 9;
                        }
                        this._drawLines(ctx, left, right, centerY, availW);
                        ctx.restore();
                    } else {
                        this._drawLines(ctx, left, right, centerY, availW);
                    }
                };
                if (scrollAlpha < 1) {
                    ctx.save();
                    ctx.globalAlpha *= scrollAlpha;
                }

                // Pin main draggable block in place and expand extra controls/slot strictly outward around it (clamp only at pane edges)
                let left;
                let right;
                let xQty;
                let xBody;
                let xSlot;
                let xRev;
                let xClose;
                if (isLeftCard) {
                    left = Math.max(6, Math.round(pinRec.left));
                    if (left + totalW > availW - 6) {
                        left = Math.max(6, Math.round(availW - 6 - totalW));
                    }
                    right = left + totalW;
                    xQty = left;
                    xBody = xQty + qtyW;
                    xSlot = xBody + bodyW;
                    xRev = xSlot + slotW;
                    xClose = xRev + revW;
                } else if (isDraftCard) {
                    right = Math.min(availW - 6, Math.round(pinRec.right));
                    if (right - totalW < 6) {
                        right = Math.min(availW - 6, Math.round(6 + totalW));
                    }
                    left = right - totalW;
                    xSlot = left;
                    xRev = xSlot + slotW;
                    xQty = xRev + revW;
                    xBody = xQty + qtyW;
                    xClose = xBody + bodyW;
                } else {
                    right = Math.min(availW - 6, Math.round(pinRec.right));
                    if (right - totalW < 6) {
                        right = Math.min(availW - 6, Math.round(6 + totalW));
                    }
                    left = right - totalW;
                    xSlot = left;
                    xRev = xSlot + slotW;
                    xClose = xRev + revW;
                    xQty = xClose + closeW;
                    xBody = xQty + qtyW;
                }
                const centerY = Math.round(this._data.points[0].y);
                const top = Math.round(centerY - (h + 1) / 2);
                const rad = Math.min(4, Math.floor((h - 1) / 2));
                const isTargetPill = Boolean(laDraw && (laDraw._tvCardRole === 'tp' || laDraw._tvCardRole === 'sl' || laDraw._tvCardRole === 'dyn'));
                const tipW = (isOrder && !isTargetPill) ? Math.min(6, Math.max(4, Math.round(h * 0.34))) : 0;
                this._tvSs2TipW = tipW;

                // Keep _cache fields exact for chart hitTest, layout coordinates & DOM slots
                const fakeCloseW = closeW > 0 ? closeW : 0;
                const fakeBodyW = Math.max(6, (totalW - fakeCloseW) * 0.6);
                const fakeQtyW = Math.max(2, totalW - fakeCloseW - fakeBodyW);
                this._cache.left = left;
                this._cache.right = right;
                this._cache.top = top;
                this._cache.bottom = top + h;
                if (right > left && laDraw && mgrDraw && (laDraw._tvNeedsSelfHealLayout || !laDraw._tvLayoutSeenByCluster)) {
                    laDraw._tvNeedsSelfHealLayout = false;
                    _scheduleSelfHealOrderLayout(mgrDraw);
                }
                this._cache._uiQtyLeft = xQty;
                this._cache._uiQtyRight = xQty + qtyW;
                this._cache._uiBodyLeft = xBody;
                this._cache._uiBodyRight = xBody + bodyW;
                this._cache._uiBodyW = bodyW;
                this._cache._uiQtyW = qtyW;
                this._cache._uiHasClose = closeW > 0;
                this._cache._uiCloseLeft = closeW > 0 ? xClose : null;
                this._cache._uiCloseRight = closeW > 0 ? (xClose + closeW) : null;
                this._cache._uiCloseW = closeW;
                this._cache._uiRevLeft = revW > 0 ? xRev : null;
                this._cache._uiRevRight = revW > 0 ? (xRev + revW) : null;
                this._cache._uiSlotLeft = slotW > 0 ? xSlot : null;
                this._cache._uiSlotRight = slotW > 0 ? (xSlot + slotW) : null;
                this._cache._uiSlotSide = slotW > 0 ? slotSide : null;
                this._cache.bodyRight = left + fakeBodyW;
                this._cache.quantityRight = left + fakeBodyW + fakeQtyW;
                this._cache.reverseButtonRight = right - fakeCloseW;
                if (hoverActiveNow || isEditExpanded(this) || hoverT > 0.01) {
                    const hasFullClose = !isCloseConfirmCard && (isOrder ? Boolean(la?.isOnCancelCallbackPresent?.()) : Boolean(la?.isOnCloseCallbackPresent?.()));
                    const fullRevW = (!isCloseConfirmCard && (revActiveNow || this._tvLastHadRev)) ? 22 : 0;
                    const fullCloseW = hasFullClose ? 22 : 0;
                    const extraFull = isDraftCard ? fullRevW : (fullRevW + fullCloseW);
                    const fullMaxExpand = isLeftCard
                        ? Math.max(0, availW - 6 - (pinRec.left + qtyW + bodyW + extraFull))
                        : Math.max(0, pinRec.right - (coreW + extraFull) - 6);
                    const fullFallback = Math.max(0, availW - (qtyW + bodyW + fullRevW + fullCloseW) - 24);
                    const fullCap = fullMaxExpand >= 60 ? fullMaxExpand : fullFallback;
                    const fullSlot = rawTargetWingW > 0 ? Math.min(rawTargetWingW, fullCap) : 0;
                    const fullTotal = qtyW + bodyW + fullRevW + fullCloseW + fullSlot;
                    let tLeft, tRight;
                    if (isLeftCard) {
                        tLeft = Math.max(6, Math.round(pinRec.left));
                        if (tLeft + fullTotal > availW - 6) tLeft = Math.max(6, Math.round(availW - 6 - fullTotal));
                        tRight = tLeft + fullTotal;
                    } else {
                        tRight = Math.min(availW - 6, Math.round(pinRec.right));
                        if (tRight - fullTotal < 6) tRight = Math.min(availW - 6, Math.round(6 + fullTotal));
                        tLeft = tRight - fullTotal;
                    }
                    const fullH = Math.max(24, Number(h) || 24);
                    const tTop = Math.round(centerY - (fullH + 1) / 2);
                    this._cache._tvTargetLeft = tLeft;
                    this._cache._tvTargetRight = tRight;
                    this._cache._tvTargetTop = tTop;
                    this._cache._tvTargetBottom = tTop + fullH;
                } else {
                    this._cache._tvTargetLeft = null;
                    this._cache._tvTargetRight = null;
                    this._cache._tvTargetTop = null;
                    this._cache._tvTargetBottom = null;
                }
                if (mgrDraw) _scheduleActivePopoverFollow(mgrDraw);

                const cleanHideCards = Boolean(
                    (laDraw && Number(laDraw._tvGroupOpacity ?? 1) <= 0.01)
                    || (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                );
                // Ensure Quantity and Price/PnL pills always stay on top of other order/target horizontal lines
                const paneHDraw = (target.mediaSize && Number.isFinite(target.mediaSize.height)) ? target.mediaSize.height : 2000;
                let clippedLines = false;
                if (!cleanHideCards && mgrDraw && typeof mgrDraw._getAllChartGroupEntries === 'function') {
                    const lineClipRects = [];
                    for (const [, grpData] of mgrDraw._getAllChartGroupEntries()) {
                        if (!grpData || grpData.destroyed) continue;
                        const ads = [grpData.posLine, grpData.line, grpData.tpLine, grpData.slLine, grpData.dynSlLine, grpData.projTpLine, grpData.tpArmLine, grpData.slArmLine];
                        for (const ad of ads) {
                            if (!ad || ad === laDraw || Number(ad._tvGroupOpacity ?? 1) <= 0.01) continue;
                            try {
                                const pvs = ad._line && typeof ad._line.paneViews === 'function' ? ad._line.paneViews() : null;
                                const pv = pvs && pvs[0];
                                const rr = pv && (pv._orderRenderer || pv._renderer);
                                const rc = rr && rr._cache;
                                if (rc && Number.isFinite(rc.left) && Number.isFinite(rc.right) && rc.right > rc.left) {
                                    const rh = (rc.bottom - rc.top) > 0 ? (rc.bottom - rc.top) : 21;
                                    const livePtY = rr._data && rr._data.points && rr._data.points[0] && Number(rr._data.points[0].y);
                                    const bTop = Number.isFinite(livePtY) ? Math.round(livePtY - (rh + 1) / 2) : rc.top;
                                    const bBot = bTop + rh;
                                    if (Number.isFinite(bTop) && (bBot + 1.5 >= centerY && bTop - 1.5 <= centerY)) {
                                        lineClipRects.push({ l: rc.left, t: bTop, r: rc.right, b: bBot });
                                    }
                                }
                            } catch (_) {}
                        }
                    }
                    if (lineClipRects.length > 0) {
                        clippedLines = true;
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(0, 0, availW, paneHDraw);
                        for (const cr of lineClipRects) {
                            ctx.rect(cr.l + 0.5, cr.t + 0.5, Math.max(0, cr.r - cr.l - 1), Math.max(0, cr.b - cr.t - 1));
                        }
                        ctx.clip('evenodd');
                        drawLinesStyled();
                        ctx.restore();
                    }
                }
                if (!clippedLines) {
                    drawLinesStyled();
                }
                if (cleanHideCards) {
                    this._cache.left = availW + 100;
                    this._cache.right = availW + 100;
                    this._cache.top = -100;
                    this._cache.bottom = -100;
                    this._cache._uiQtyLeft = availW + 100;
                    this._cache._uiQtyRight = availW + 100;
                    this._cache._uiBodyLeft = availW + 100;
                    this._cache._uiBodyRight = availW + 100;
                    this._cache._uiRevLeft = null;
                    this._cache._uiCloseLeft = null;
                    this._cache._uiCloseRight = null;
                    this._cache._uiRevRight = null;
                    this._cache.bodyRight = availW + 100;
                    this._cache.quantityRight = availW + 100;
                    this._cache.reverseButtonRight = availW + 100;
                    if (scrollAlpha < 1) ctx.restore();
                    return;
                }

                const hoverFeatAlpha = Math.max(0, Math.min(1, (hoverT - 0.1) / 0.9));
                const chipHits = [];
                this._cache._uiChipHits = chipHits;
                const drawSegDividers = (segs, divCol, divAlpha, skipBordersFn = null) => {
                    const vis = segs.filter(s => s && s.w > 0);
                    if (vis.length < 2) return;
                    ctx.save();
                    ctx.strokeStyle = divCol;
                    ctx.globalAlpha = divAlpha;
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    for (let i = 1; i < vis.length; i++) {
                        if (skipBordersFn && skipBordersFn(vis[i - 1], vis[i])) continue;
                        const dx = vis[i].x + 0.5;
                        ctx.moveTo(dx, top + 3.5);
                        ctx.lineTo(dx, top + h - 3.5);
                    }
                    ctx.stroke();
                    ctx.restore();
                };

                if (isOrder) {
                    const bx = left + 0.5;
                    const by = top + 0.5;
                    const bw = totalW - 1;
                    const bh = h - 1;
                    const borderColor = la.getBodyBorderColor();
                    const bodyBg = la.getBodyBackgroundColor();
                    const isHiddenOrdOp = laDraw && Number(laDraw._tvGroupOpacity ?? 1) <= 0.01;
                    const isDraftMktOrDisc = Boolean(
                        this._tvLineAdapter &&
                        this._tvLineAdapter._tvGroupTicket === '__DRAFT__' &&
                        la.getQuantityBackgroundColor() &&
                        la.getBodyBackgroundColor() !== '#ffffff' &&
                        la.getBodyBackgroundColor() !== '#1e222d'
                    );
                    ctx.save();
                    buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                    if (!isHiddenOrdOp) {
                        ctx.fillStyle = isDarkCardAll ? '#1e222d' : '#ffffff';
                        ctx.fill();
                    }
                    ctx.fillStyle = bodyBg;
                    ctx.fill();
                    const mixOrd = laDraw && laDraw._tvMixedBuySell;
                    if (mixOrd && !isEditExpanded(this)) {
                        const isDarkCard = Boolean(mgrDraw && mgrDraw.getTheme && mgrDraw.getTheme().isDark);
                        _drawMixedTwoLineLeftAndBody(ctx, { bx, by, bw, bh, xQty, qtyW, xBody, bodyW, top, h, rad, tipW, isOrder: true, isDark: isDarkCard, mix: mixOrd, baseFont: la.getBodyFont?.(), qtyFont: la.getQuantityFont?.(), squeezeTier: (laDraw && laDraw._tvSqueezeTier) || 0 });
                    } else {
                        if (qtyW > 0) {
                            const effQFont = getEffQtyFont(this, laDraw);
                            if (isDraftMktOrDisc) {
                                ctx.save();
                                buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                                ctx.clip();
                                ctx.fillStyle = la.getQuantityBackgroundColor();
                                ctx.fillRect(xQty, by, qtyW - 0.5, bh);
                                ctx.restore();
                                ctx.save();
                                ctx.textAlign = 'center';
                                ctx.textBaseline = 'middle';
                                ctx.font = effQFont;
                                ctx.fillStyle = la.getQuantityTextColor();
                                ctx.fillText(String(this._getQuantity()), xQty + qtyW / 2, top + h / 2);
                                ctx.restore();
                            } else {
                                // Draw Qty using crisp accent text
                                ctx.save();
                                ctx.textAlign = 'center';
                                ctx.textBaseline = 'middle';
                                ctx.font = effQFont;
                                ctx.fillStyle = borderColor;
                                ctx.fillText(String(this._getQuantity()), xQty + qtyW / 2, top + h / 2);
                                ctx.restore();
                            }
                        }
                        if (bodyW > 0) {
                            const effBFont = getEffBodyFont(this, laDraw);
                            const bodyAtRightTip = (xBody + bodyW) >= right - 1;
                            const bodyCenterX = xBody + bodyW / 2 - (bodyAtRightTip ? Math.round(tipW * 0.35) : 0);
                            ctx.save();
                            ctx.textAlign = 'center';
                            ctx.textBaseline = 'middle';
                            ctx.font = effBFont;
                            ctx.fillStyle = la.getBodyTextColor();
                            ctx.fillText(String(la.getText() || ''), bodyCenterX, top + h / 2);
                            ctx.restore();
                        }
                    }
                    const ordSegs = isLeftCard
                        ? [{ k: 'qty', x: xQty, w: qtyW }, { k: 'body', x: xBody, w: bodyW }, { k: 'slot', x: xSlot, w: slotW }, { k: 'rev', x: xRev, w: revW }, { k: 'close', x: xClose, w: closeW }]
                        : (isDraftCard
                            ? [{ k: 'slot', x: xSlot, w: slotW }, { k: 'rev', x: xRev, w: revW }, { k: 'qty', x: xQty, w: qtyW }, { k: 'body', x: xBody, w: bodyW }, { k: 'close', x: xClose, w: closeW }]
                            : [{ k: 'slot', x: xSlot, w: slotW }, { k: 'rev', x: xRev, w: revW }, { k: 'close', x: xClose, w: closeW }, { k: 'qty', x: xQty, w: qtyW }, { k: 'body', x: xBody, w: bodyW }]);
                    drawSegDividers(ordSegs, borderColor, 0.3);
                    if (!(targetEditSlotW > 0) && slotW > 6 && chipsSpec && chipsSpec.chips && chipsSpec.chips.length > 0 && (hoverFeatAlpha > 0.02 || chipsSpec.hasAlwaysVisible)) {
                        _drawCardHoverChips(ctx, xSlot, top, h, slotW, chipsSpec, isDarkCardAll, hoverFeatAlpha, chipHits);
                    }
                    if (revW > 0) {
                        const revAtRightEdge = (xRev + revW) >= right - 1;
                        ctx.save();
                        ctx.globalAlpha *= hoverFeatAlpha;
                        drawReverseIcon(ctx, revAtRightEdge ? (xRev - Math.round(tipW * 0.15)) : xRev, top, revW, h, la.getCancelButtonIconColor());
                        ctx.restore();
                    }
                    if (closeW > 0) {
                        const closeAtRightEdge = (xClose + closeW) >= right - 1;
                        const isHiddenOp = laDraw && Number(laDraw._tvGroupOpacity ?? 1) <= 0.01;
                        const trashCol = isHiddenOp ? 'rgba(0, 0, 0, 0)' : (la.getBlocked && la.getBlocked() ? '#94a3b8' : '#f23645');
                        ctx.save();
                        if (!isDraftCard) ctx.globalAlpha *= hoverFeatAlpha;
                        drawCrossIcon(ctx, closeAtRightEdge ? (xClose - Math.round(tipW * 0.2)) : xClose, top, closeW, h, trashCol);
                        ctx.restore();
                        if (la.getBlocked && la.getBlocked()) {
                            ctx.save();
                            buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                            ctx.clip();
                            ctx.fillStyle = 'rgba(140, 140, 140, 0.75)';
                            ctx.fillRect(xClose, by, closeW, bh);
                            ctx.restore();
                        }
                    }
                    const cardGlow = laDraw && laDraw._tvGlowMode;
                    if (cardGlow === 'gapped') {
                        buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                        ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
                        ctx.fill();
                        ctx.save();
                        buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                        ctx.shadowColor = 'rgba(239, 68, 68, 0.92)';
                        ctx.shadowBlur = 11;
                        ctx.strokeStyle = '#ef4444';
                        ctx.lineWidth = 1.75;
                        ctx.stroke();
                        ctx.restore();
                    } else if (cardGlow === 'armed') {
                        ctx.save();
                        buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                        ctx.shadowColor = 'rgba(16, 185, 129, 0.82)';
                        ctx.shadowBlur = 9;
                        ctx.strokeStyle = '#10b981';
                        ctx.lineWidth = 1.45;
                        ctx.stroke();
                        ctx.restore();
                    } else {
                        buildCardOuterPath(ctx, bx, by, bw, bh, rad, tipW);
                        ctx.strokeStyle = borderColor;
                        ctx.lineWidth = 1;
                        ctx.stroke();
                    }
                    ctx.restore();
                } else {
                    const bx = left + 0.5;
                    const by = top + 0.5;
                    const bw = totalW - 1;
                    const bh = h - 1;
                    const borderColor = la.getBodyBorderColor();
                    const isHiddenPosBack = laDraw && Number(laDraw._tvGroupOpacity ?? 1) <= 0.01;
                    ctx.save();
                    buildCardOuterPath(ctx, bx, by, bw, bh, rad, 0);
                    if (!isHiddenPosBack) {
                        ctx.fillStyle = isDarkCardAll ? '#1e222d' : '#ffffff';
                        ctx.fill();
                    }
                    ctx.fillStyle = la.getBodyBackgroundColor();
                    ctx.fill();
                    const mixPos = laDraw && laDraw._tvMixedBuySell;
                    if (mixPos && !isEditExpanded(this)) {
                        const isDarkCard = Boolean(mgrDraw && mgrDraw.getTheme && mgrDraw.getTheme().isDark);
                        _drawMixedTwoLineLeftAndBody(ctx, { bx, by, bw, bh, xQty, qtyW, xBody, bodyW, top, h, rad, tipW: 0, isOrder: false, isDark: isDarkCard, mix: mixPos, baseFont: la.getBodyFont?.(), qtyFont: la.getQuantityFont?.(), squeezeTier: (laDraw && laDraw._tvSqueezeTier) || 0 });
                    } else {
                        if (qtyW > 0) {
                            ctx.save();
                            buildRoundRectPath(ctx, bx, by, bw, bh, [rad, rad, rad, rad]);
                            ctx.clip();
                            ctx.fillStyle = la.getQuantityBackgroundColor();
                            ctx.fillRect(xQty, by, qtyW, bh);
                            ctx.restore();
                            this._drawQuantityText(ctx, xQty, top);
                        }
                        if (bodyW > 0) {
                            this._drawBodyText(ctx, xBody, top);
                        }
                    }
                    const posSegs = isLeftCard
                        ? [{ k: 'qty', x: xQty, w: qtyW }, { k: 'body', x: xBody, w: bodyW }, { k: 'slot', x: xSlot, w: slotW }, { k: 'rev', x: xRev, w: revW }, { k: 'close', x: xClose, w: closeW }]
                        : [{ k: 'slot', x: xSlot, w: slotW }, { k: 'rev', x: xRev, w: revW }, { k: 'close', x: xClose, w: closeW }, { k: 'qty', x: xQty, w: qtyW }, { k: 'body', x: xBody, w: bodyW }];
                    drawSegDividers(posSegs, borderColor, 0.28, (a, b) => a.k === 'qty' || b.k === 'qty');
                    if (!(targetEditSlotW > 0) && slotW > 6 && chipsSpec && chipsSpec.chips && chipsSpec.chips.length > 0 && (hoverFeatAlpha > 0.02 || chipsSpec.hasAlwaysVisible)) {
                        _drawCardHoverChips(ctx, xSlot, top, h, slotW, chipsSpec, isDarkCardAll, hoverFeatAlpha, chipHits);
                    }
                    if (revW > 0) {
                        ctx.save();
                        ctx.globalAlpha *= hoverFeatAlpha;
                        drawReverseIcon(ctx, xRev, top, revW, h, la.getCloseButtonIconColor());
                        ctx.restore();
                    }
                    if (closeW > 0) {
                        const isHiddenPosOp = laDraw && Number(laDraw._tvGroupOpacity ?? 1) <= 0.01;
                        const trashPosCol = isHiddenPosOp ? 'rgba(0, 0, 0, 0)' : (la._blocked ? '#94a3b8' : '#f23645');
                        ctx.save();
                        ctx.globalAlpha *= hoverFeatAlpha;
                        drawCrossIcon(ctx, xClose, top, closeW, h, trashPosCol);
                        ctx.restore();
                        if (la._blocked) {
                            ctx.save();
                            buildRoundRectPath(ctx, bx, by, bw, bh, [rad, rad, rad, rad]);
                            ctx.clip();
                            ctx.fillStyle = 'rgba(140, 140, 140, 0.75)';
                            ctx.fillRect(xClose, by, closeW, bh);
                            ctx.restore();
                        }
                    }
                    buildRoundRectPath(ctx, bx, by, bw, bh, [rad, rad, rad, rad]);
                    ctx.strokeStyle = borderColor;
                    ctx.lineWidth = 1;
                    ctx.stroke();
                    ctx.restore();
                }
                if (scrollAlpha < 1) {
                    ctx.restore();
                }
            };
        }
        if (typeof r.hitTest === 'function' && !r._tvSs2HitPatched) {
            const origHit = r.hitTest;
            r._tvSs2HitPatched = true;
            r.hitTest = function (pt) {
                if (window.TVDraftOrderModes && ((typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                    || (typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool({ chartLocalPoint: pt })))) {
                    return null;
                }
                const c = this._cache;
                if (!c || !pt || !Number.isFinite(c._uiQtyRight) || !Number.isFinite(c._uiBodyRight)) {
                    return origHit.apply(this, arguments);
                }
                if (pt.y < c.top || pt.y > c.bottom || pt.x < c.left || pt.x > c.right) {
                    return null;
                }
                const qtyL = Number.isFinite(c._uiQtyLeft) ? c._uiQtyLeft : c.left;
                const bodyL = Number.isFinite(c._uiBodyLeft) ? c._uiBodyLeft : (c._uiBodyRight - (Number.isFinite(c._uiBodyW) ? c._uiBodyW : 0));
                if (c._uiHasClose && Number.isFinite(c._uiCloseLeft) && Number.isFinite(c._uiCloseRight) && pt.x >= c._uiCloseLeft && pt.x < c._uiCloseRight) {
                    const synthCloseX = c.right - Math.max(2, (c._uiCloseW || 18) * 0.5);
                    return origHit.call(this, { x: synthCloseX, y: pt.y });
                }
                if (pt.x >= qtyL && pt.x < c._uiQtyRight) {
                    const mapped = { x: Math.min(c.quantityRight - 1, c.bodyRight + Math.max(1, pt.x - qtyL)), y: pt.y };
                    return origHit.call(this, mapped);
                }
                if (pt.x >= bodyL && pt.x < c._uiBodyRight) {
                    const mapped = { x: Math.min(c.bodyRight - 1, c.left + Math.max(2, pt.x - bodyL)), y: pt.y };
                    return origHit.call(this, mapped);
                }
                if (Array.isArray(c._uiChipHits)) {
                    for (const ch of c._uiChipHits) {
                        if (pt.x >= ch.x1 && pt.x <= ch.x2 && pt.y >= ch.y1 && pt.y <= ch.y2) {
                            return origHit.call(this, { x: c.left + 2, y: pt.y });
                        }
                    }
                }
                if (Number.isFinite(c._uiSlotLeft) && Number.isFinite(c._uiSlotRight) && pt.x >= c._uiSlotLeft && pt.x < c._uiSlotRight) {
                    return origHit.call(this, { x: c.left + 2, y: pt.y });
                }
                if (Number.isFinite(c._uiRevLeft) && Number.isFinite(c._uiRevRight) && pt.x >= c._uiRevLeft && pt.x < c._uiRevRight) {
                    return origHit.call(this, { x: c.left + 2, y: pt.y });
                }
                if (!c._uiHasClose && pt.x >= c.reverseButtonRight) {
                    return null;
                }
                return origHit.call(this, { x: c.left + 2, y: pt.y });
            };
        }
        if (isOrder) {
            const proto = Object.getPrototypeOf(r);
            if (proto && proto !== Object.prototype && typeof proto._drawImpl === 'function' && !proto._tvSs2ProtoHooked) {
                proto._tvSs2ProtoHooked = true;
                const protoOrigDraw = proto._drawImpl;
                proto._drawImpl = function (target) {
                    if (!this._tvPatchedRoundedCard && this._adapter) {
                        patchRoundedCardRenderer(this);
                        if (this._tvPatchedRoundedCard) return this._drawImpl(target);
                    }
                    return protoOrigDraw.apply(this, arguments);
                };
            }
        }
        return true;
    }

    function handleChartTouchTap(ui, e, iframeDoc) {
        try {
            if (!ui || !e) return null;
            ui._lastTouchInteractAt = Date.now();
            if (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return null;
            if (window.TVDraftOrderModes && ((typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                || (typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool(e)))) {
                return null;
            }
            if (!e.target || (typeof ui._isMainChartCanvasTarget === 'function' && !ui._isMainChartCanvasTarget(e.target))) {
                return null;
            }
            const directChipHit = findCardChipHit(ui, e);
            if (directChipHit) {
                triggerCardChipAction(ui, directChipHit);
                return { action: 'chip_click', ticket: directChipHit.ticket, field: directChipHit.field };
            }
            const rect = e.target.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;
            ui._lastChartLocalX = localX;
            ui._lastChartLocalY = localY;
            const _ifElMv0 = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
            const _ifRMv0 = _ifElMv0 && _ifElMv0.getBoundingClientRect ? _ifElMv0.getBoundingClientRect() : { left: 0, top: 0 };
            const _vpMvX0 = Number.isFinite(e.clientX) ? (_ifRMv0.left + e.clientX) : NaN;
            const _vpMvY0 = Number.isFinite(e.clientY) ? (_ifRMv0.top + e.clientY) : NaN;
            if (Number.isFinite(_vpMvX0) && Number.isFinite(_vpMvY0)) {
                ui._lastParentMouse = { clientX: _vpMvX0, clientY: _vpMvY0, at: Date.now() };
                if (isPointInHybridHoverZone(ui, _vpMvX0, _vpMvY0)) {
                    if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                    if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                    if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                    if (ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
                    return;
                }
            }
            if (!Number.isFinite(localX) || !Number.isFinite(localY)) return null;

            const activeHoverTicket = ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : null;
            const entries = typeof ui._getAllChartGroupEntries === 'function' ? [...ui._getAllChartGroupEntries()] : [];
            if (activeHoverTicket != null) {
                entries.sort((a, b) => {
                    const aAct = String(a[0]) === activeHoverTicket ? 0 : (String(a[0]) === '__DRAFT__' ? 1 : 2);
                    const bAct = String(b[0]) === activeHoverTicket ? 0 : (String(b[0]) === '__DRAFT__' ? 1 : 2);
                    return aAct - bAct;
                });
            }

            let match = null;
            for (const [ticket, data] of entries) {
                if (!data || data.destroyed) continue;
                const entryAdapter = data.posLine || data.line;
                const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
                const candidates = [
                    { adapter: data.tpLine, kind: 'tp', projKind: 'tp', stealthField: 'tp' },
                    { adapter: data.slLine, kind: 'sl', projKind: 'sl', stealthField: 'sl' },
                    { adapter: data.dynSlLine, kind: 'dyn_sl', projKind: 'dyn', stealthField: 'sl' },
                    { adapter: data.tpArmLine, kind: 'tp', projKind: null, stealthField: 'tp' },
                    { adapter: data.slArmLine, kind: 'sl', projKind: null, stealthField: 'sl' },
                    { adapter: entryAdapter, kind: 'main', projKind: data.pos ? 'pos' : null, stealthField: null },
                ];

                for (const item of candidates) {
                    const ad = item.adapter;
                    if (!ad) continue;
                    if (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01) continue;
                    const m = typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(ad) : null;
                    if (!m || !m.cache) continue;
                    const c = m.cache;
                    if (!Number.isFinite(c.top) || !Number.isFinite(c.bottom) || localY < c.top - 6 || localY > c.bottom + 6) {
                        continue;
                    }
                    if (!Number.isFinite(c.left) || !Number.isFinite(c.right) || localX < c.left - 4 || localX > c.right + 4) {
                        continue;
                    }
                    const isCloseVisible = String(ticket) === '__DRAFT__'
                        || (ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === String(ticket))
                        || (ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket));
                    if (isCloseVisible) {
                        const hitMappedClose = (Number.isFinite(c._uiCloseLeft) && Number.isFinite(c._uiCloseRight))
                            ? (localX >= c._uiCloseLeft - 2 && localX <= c._uiCloseRight + 2)
                            : (() => {
                                const closeBtnLeft = Number.isFinite(c.reverseButtonRight)
                                    ? c.reverseButtonRight
                                    : (Number.isFinite(c.quantityRight) && typeof ad.getCancellable === 'function' && ad.getCancellable()
                                        ? c.quantityRight
                                        : (c.right - 24));
                                return Number.isFinite(closeBtnLeft) && localX >= closeBtnLeft;
                            })();
                        if (hitMappedClose) {
                            return { action: 'close_button', ticket };
                        }
                    }
                    const stealthTarget = (item.stealthField && posLike && typeof ui._resolveStealthTriggerLineInfo === 'function' && ui._resolveStealthTriggerLineInfo(posLike, item.stealthField))
                        ? { ticket, field: item.stealthField }
                        : null;
                    const projTarget = (item.projKind && posLike)
                        ? { kind: item.projKind, data, pos: posLike, lineObj: ad }
                        : null;
                    match = { ticket, data, kind: item.kind, adapter: ad, stealthTarget, projTarget };
                    break;
                }
                if (match) break;
            }

            if (!match) {
                if (ui._pendingTargetConfirm && ui._pendingTargetConfirm.status === 'idle') {
                    const pType = ui._pendingTargetConfirm.actionType;
                    const isDestructMob = pType === 'close_position' || pType === 'cancel_order' || ui._pendingTargetConfirm.nextPrice === 0;
                    const isDraftMob = Boolean(String(ui._pendingTargetConfirm.ticket) === '__DRAFT__' || (ui._pendingTargetConfirm.ord && ui._pendingTargetConfirm.ord.isDraft));
                    if ((isDestructMob || isDraftMob) && typeof ui._dismissTargetConfirmBar === 'function') {
                        ui._dismissTargetConfirmBar({ revert: false });
                        return { action: isDraftMob ? 'collapse_draft_bar' : 'dismiss_destructive' };
                    }
                }
                if (!ui._pendingTargetConfirm && (ui._touchHoverPinned || ui._mobTapQuickCtx != null || ui._crosshairQuickCtx != null || ui._hoveredOrderTicket != null || ui._touchPinnedTicket != null || ui._hoveredStealthTarget != null || ui._hoveredLineTarget != null || ui._mobileClusterKey != null)) {
                    ui._touchHoverPinned = false;
                    ui._touchPinnedKind = null;
                    ui._touchPinnedTicket = null;
                    ui._mobileClusterKey = null;
                    ui._mobTapQuickCtx = null;
                    ui._hoveredLineTarget = null;
                    hideCrosshairQuickRail(ui);
                    hideMobileOrderHud(ui);
                    if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
                    if (typeof ui._applyChartHoverState === 'function') ui._applyChartHoverState(null, null, iframeDoc, null);
                    return { action: 'clear_hover' };
                }
                if (!ui._pendingTargetConfirm && ui._tvExpandedClusterKey != null) {
                    ui._tvExpandedClusterKey = null;
                    layoutOverlappingChartLines(ui);
                    refreshOrderGroupHighlight(ui, iframeDoc);
                    return { action: 'cluster_collapse' };
                }
                if (ui._armedQuickPlace && !ui._pendingTargetConfirm && !ui._tvChartScrolling && typeof ui._getMainChartPriceAtClientY === 'function') {
                    const arm = ui._armedQuickPlace;
                    const tapPx = ui._getMainChartPriceAtClientY(e.target, e.clientY);
                    if (tapPx > 0) {
                        const ctxArm = _computeQuickAxisActionsAtPrice(ui, tapPx);
                        const matchArm = ctxArm && ctxArm.actions.find(a => a.kind === 'pool' && a.role === arm.role);
                        ui._armedQuickPlace = null;
                        if (matchArm) {
                            executeQuickAxisAction(ui, ctxArm, matchArm);
                            return { action: 'armed_pool_create', price: ctxArm.price };
                        }
                        const armPos = (Array.isArray(ui.positions) ? ui.positions : []).find(p => p && Number(p.lots || 0) > 1e-6 && String(p.symbol || '').split(':').pop().toUpperCase().trim() === String(arm.symbol || '').split(':').pop().toUpperCase().trim()) || (Array.isArray(ui.positions) ? ui.positions[0] : null);
                        if (armPos) {
                            const ent = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries().find(([t]) => String(t) === String(armPos.ticket)) : null;
                            _queueHybridPoolCreateConfirm(ui, armPos, ent ? ent[1] : null, arm.role, tapPx, { mode: 'confirm' });
                            return { action: 'armed_pool_create', price: tapPx };
                        }
                    }
                    ui._armedQuickPlace = null;
                }
                if (!ui._pendingTargetConfirm && !ui._tvChartScrolling && _isYBandClearOfOrders(ui, iframeDoc, localY)) {
                    if (showMobileEmptyTapHud(ui, e.target, e.clientY, iframeDoc)) {
                        return { action: 'mob_empty_tap' };
                    }
                }
                return null;
            }

            const { ticket, data, kind, adapter, stealthTarget, projTarget } = match;
            const isDraft = String(ticket) === '__DRAFT__' || Boolean(data.ord && data.ord.isDraft);

            if (isDraft) {
                ui._touchHoverPinned = true;
                ui._touchPinnedKind = kind;
                ui._mobileClusterKey = null;
                ui._hoveredLineTarget = null;
                hideMobileOrderHud(ui);
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
                const alreadyOpenDraft = Boolean(ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === '__DRAFT__' && ui._pendingTargetConfirm.actionType === 'edit_pending_order');
                if (!alreadyOpenDraft) ui._draftHoverAutoOpened = false;
                if (typeof ui._applyChartHoverState === 'function') {
                    ui._applyChartHoverState(ticket, stealthTarget, iframeDoc, adapter);
                }
                return { action: 'draft_open', ticket };
            }

            const activeCluster = ui._tvClusterByAdapter ? ui._tvClusterByAdapter.get(adapter) : null;
            if (activeCluster && String(activeCluster.leaderTicket) === String(ticket)) {
                ui._mobileClusterKey = activeCluster.key;
                ui._touchHoverPinned = true;
                ui._touchPinnedKind = 'main';
                ui._touchPinnedTicket = null;
                ui._hoveredLineTarget = null;
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
                if (ui._hoveredOrderTicket != null || ui._hoveredStealthTarget != null) {
                    if (typeof ui._applyChartHoverState === 'function') ui._applyChartHoverState(null, null, iframeDoc, null);
                }
                syncMobileOrderHud(ui);
                return { action: 'cluster_open', clusterKey: activeCluster.key, count: activeCluster.count };
            }

            const wasSameTicket = ui._hoveredOrderTicket != null && String(ui._hoveredOrderTicket) === String(ticket);
            const wasSameKind = !ui._touchPinnedKind || ui._touchPinnedKind === kind;

            if (!wasSameTicket || !wasSameKind) {
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = true;
                ui._touchPinnedKind = kind;
                ui._touchPinnedTicket = ticket;
                ui._hoveredLineTarget = (projTarget && kind !== 'main') ? projTarget : null;
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
                hideMobileOrderHud(ui);
                if (typeof ui._applyChartHoverState === 'function') {
                    ui._applyChartHoverState(ticket, stealthTarget, iframeDoc, adapter);
                }
                syncMobileOrderHud(ui);
                return { action: 'pin_hover', ticket, kind };
            }

            // Second tap on the already-pinned pill opens the matching editor directly (replaces mobile dblclick)
            ui._touchHoverPinned = true;
            ui._touchPinnedKind = kind;
            hideMobileOrderHud(ui);
            if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            hideMobileOrderHud(ui);
            if (data.pos) {
                if (kind === 'tp' || kind === 'sl' || kind === 'dyn_sl') {
                    ui._openTargetPriceEditor(data, data.pos, kind, adapter);
                } else {
                    ui._openProtectionModalSafe(data.pos, data, data.posLine);
                }
            } else if (data.ord) {
                if (kind === 'tp' || kind === 'sl' || kind === 'dyn_sl') {
                    ui._openPendingTargetPriceEditor(data, data.ord, kind, adapter);
                } else {
                    ui.openPendingOrderInlineEditor(data.ord, data, data.line, { force: true });
                }
            }
            return { action: 'open_editor', ticket, kind };
        } catch (_) {
            return null;
        }
    }

    function ensureConfirmCardCss() {
        try {
            const prevCardCss = document.getElementById('tv-confirm-card-css');
            const cardCssVer = 'v11';
            if ((!prevCardCss || prevCardCss.dataset.v !== cardCssVer) && document.head) {
                const cardCss = prevCardCss || document.createElement('style');
                cardCss.id = 'tv-confirm-card-css';
                cardCss.dataset.v = cardCssVer;
                cardCss.textContent = `
                    #tv-target-confirm-bar button,
                    #tv-target-confirm-actions button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        cursor: pointer;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-target-confirm-bar button:active,
                    #tv-target-confirm-actions button:active {
                        transform: scale(0.95);
                    }
                    #tv-target-confirm-bar input,
                    #tv-target-confirm-bar select {
                        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card {
                        overflow: hidden !important;
                        align-items: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-slot-hide-tag,
                    #tv-line-hover-projection.tv-hover-proj-in-card .tv-slot-hide-tag {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input,
                    #tv-target-confirm-bar.tv-confirm-in-card select {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        min-height: 0 !important;
                        border: none !important;
                        border-bottom: 1.5px solid rgba(128,134,148,0.34) !important;
                        border-radius: 3px 3px 0 0 !important;
                        background: rgba(128,134,148,0.08) !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        line-height: 1 !important;
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                        outline: none !important;
                        box-shadow: none !important;
                        box-sizing: border-box !important;
                        margin: 0 !important;
                        vertical-align: middle !important;
                        flex-shrink: 0 !important;
                        min-width: calc(36px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-target-price-input {
                        width: calc(56px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(44px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        width: calc(48px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(38px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-tf-select,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-exit-select {
                        width: auto !important;
                        max-width: calc(52px * var(--tv-slot-scale, 1)) !important;
                        min-width: 0 !important;
                        padding: 0 calc(2px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card[data-theme="dark"] input,
                    #tv-target-confirm-bar.tv-confirm-in-card[data-theme="dark"] select {
                        background: rgba(255,255,255,0.06) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card select:focus {
                        border-bottom-color: currentColor !important;
                        background: rgba(128,134,148,0.14) !important;
                        outline: none !important;
                        box-shadow: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-tp,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-tp {
                        border-bottom-color: rgba(8,153,129,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-tp:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-tp:focus {
                        border-bottom-color: #089981 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-sl,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-sl,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        border-bottom-color: rgba(242,54,69,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-sl:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-sl:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input:focus {
                        border-bottom-color: #f23645 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-price {
                        border-bottom-color: rgba(41,98,255,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-price:focus {
                        border-bottom-color: #2962ff !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input::placeholder {
                        font-weight: 500 !important;
                        opacity: 0.48 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input::-webkit-outer-spin-button,
                    #tv-target-confirm-bar.tv-confirm-in-card input::-webkit-inner-spin-button {
                        -webkit-appearance: none !important;
                        margin: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card select {
                        border-radius: 3px !important;
                        border-bottom: none !important;
                        padding: 0 calc(3px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(74px * var(--tv-slot-scale, 1)) !important;
                        cursor: pointer !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-tf-select {
                        min-width: calc(46px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-exit-select {
                        min-width: calc(54px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(70px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card button {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        min-height: 0 !important;
                        border: none !important;
                        border-radius: 3px !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        line-height: 1 !important;
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                        box-sizing: border-box !important;
                        flex-shrink: 0 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group {
                        display: inline-flex !important;
                        align-items: center !important;
                        height: 18px !important;
                        border-radius: 4px !important;
                        overflow: hidden !important;
                        background: rgba(128,134,148,0.06) !important;
                        box-shadow: inset 0 0 0 1px rgba(128,134,148,0.16) !important;
                        flex-shrink: 0 !important;
                    }
                    #tv-target-confirm-bar[data-theme="dark"] .tv-seg-group {
                        background: rgba(255,255,255,0.04) !important;
                        box-shadow: inset 0 0 0 1px rgba(255,255,255,0.12) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group > :not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group button {
                        height: 100% !important;
                        border: none !important;
                        border-radius: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group input {
                        height: 100% !important;
                        border-radius: 0 !important;
                        background: transparent !important;
                        border-bottom-width: 1.5px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group button {
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth {
                        background: transparent !important;
                        padding: 0 8px !important;
                        min-width: 26px !important;
                        gap: 4px !important;
                        opacity: 0.78;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-stealth {
                        padding: 0 calc(6px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth:hover {
                        background: rgba(128,134,148,0.12) !important;
                        opacity: 0.96;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth.is-on {
                        background: rgba(13,148,136,0.18) !important;
                        color: #0d9488 !important;
                        box-shadow: inset 0 -1.5px 0 #0d9488 !important;
                        opacity: 1 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode {
                        background: transparent !important;
                        padding: 0 8px !important;
                        font-weight: 700 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-mode {
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-leg button {
                        padding: 0 9px !important;
                        min-width: 38px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-leg button {
                        padding: 0 calc(8px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(36px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode:hover {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode.is-on {
                        background: rgba(139,92,246,0.20) !important;
                        color: #8b5cf6 !important;
                        box-shadow: inset 0 -1.5px 0 #8b5cf6 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg {
                        gap: 0 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > select,
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > button {
                        border: none !important;
                        border-radius: 0 !important;
                        background: transparent !important;
                        box-shadow: none !important;
                        height: 100% !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > :not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-qty-group > span:last-child {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-shadow: inset 0 0 0 1px rgba(41,98,255,0.22) !important;
                        border-radius: 4px !important;
                        background: rgba(41,98,255,0.06) !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-qty-group button {
                        height: 100% !important;
                        width: calc(15px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-lots,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty {
                        height: 100% !important;
                        width: calc(34px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(24px * var(--tv-slot-scale, 1)) !important;
                        border: none !important;
                        box-shadow: none !important;
                        background: transparent !important;
                        padding: 0 2px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty-group button {
                        height: 100% !important;
                        width: calc(14px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-shadow: inset 0 0 0 1px rgba(124,58,237,0.34) !important;
                        border-radius: 4px !important;
                        background: rgba(124,58,237,0.08) !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty-group button {
                        height: 100% !important;
                        width: calc(15px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty {
                        height: 100% !important;
                        width: calc(34px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(28px * var(--tv-slot-scale, 1)) !important;
                        border: none !important;
                        box-shadow: none !important;
                        background: transparent !important;
                        padding: 0 2px !important;
                        text-align: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty-group {
                        height: 36px !important;
                        border-radius: 8px !important;
                        box-shadow: inset 0 0 0 1px rgba(124,58,237,0.38) !important;
                        background: rgba(124,58,237,0.08) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty-group button {
                        height: 100% !important;
                        min-width: 32px !important;
                        font-size: 15px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty {
                        height: 100% !important;
                        width: 48px !important;
                        font-size: 14px !important;
                        border: none !important;
                        background: transparent !important;
                        text-align: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-all,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-go,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-cancel {
                        min-height: 36px !important;
                        padding: 0 11px !important;
                        border-radius: 8px !important;
                        font-size: 12.5px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed input {
                        max-width: calc(54px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-hardsl-input {
                        width: calc(49px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed select {
                        max-width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-tf-select {
                        min-width: calc(40px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(42px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-exit-select {
                        min-width: calc(46px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(50px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-wick-toggle {
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-stealth-toggle {
                        min-width: calc(20px * var(--tv-slot-scale, 1)) !important;
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-seg-sl > span:first-child {
                        padding: 0 2px !important;
                        font-size: calc(8.5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-slot-hide-prev {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-seg-leg button {
                        min-width: 0 !important;
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-in-card {
                        overflow: hidden !important;
                        align-items: stretch !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-in-card button {
                        height: 100% !important;
                        max-height: 100% !important;
                        min-height: 0 !important;
                        border-radius: 0 !important;
                        padding: 0 calc(6px * var(--tv-slot-scale, 1)) !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        box-sizing: border-box !important;
                        border: none !important;
                    }
                    #tv-target-confirm-actions[data-flex-dir="row"] > button:not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.22) !important;
                    }
                    #tv-target-confirm-actions[data-flex-dir="row-reverse"] > button:not(:last-child) {
                        border-left: 1px solid rgba(128,134,148,0.22) !important;
                    }
                    #tv-target-confirm-bar button:hover {
                        filter: brightness(0.94);
                    }
                    #tv-target-confirm-actions #tv-target-confirm-edit:hover,
                    #tv-target-confirm-actions #tv-target-confirm-cancel:hover {
                        background: rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-cancel[data-safe-default="1"] {
                        background: rgba(128,134,148,0.12) !important;
                        box-shadow: inset 0 -2px 0 rgba(128,134,148,0.45);
                    }
                    #tv-target-confirm-actions #tv-target-confirm-cancel[data-safe-default="1"]:hover {
                        background: rgba(128,134,148,0.24) !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-apply:hover {
                        background: var(--tv-apply-hover-bg, #2962ff) !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-card-ui #tv-target-confirm-apply:hover {
                        background: #f23645 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-close-last-close[data-card-tone="sky"]:hover {
                        background: #0284c7 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-close-last-close[data-card-tone="amber"]:hover {
                        background: #d97706 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-remove-both-sl-btn:hover {
                        background: #f23645 !important;
                        color: #ffffff !important;
                    }
                    #tv-cluster-picker button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-cluster-picker button:active {
                        transform: scale(0.95);
                    }
                    #tv-cluster-picker .tv-cp-row {
                        transition: background 0.12s ease;
                    }
                    #tv-cluster-picker .tv-cp-row:hover {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-cluster-picker .tv-cp-row-yes,
                    #tv-cluster-picker #tv-cp-confirm-go {
                        background: rgba(242,54,69,0.08) !important;
                        color: #f23645 !important;
                    }
                    #tv-cluster-picker .tv-cp-x:hover,
                    #tv-cluster-picker .tv-cp-row-yes:hover,
                    #tv-cluster-picker #tv-cp-closeall:hover:not(:disabled),
                    #tv-cluster-picker #tv-cp-confirm-go:hover:not(:disabled) {
                        background: #f23645 !important;
                        color: #ffffff !important;
                        border-color: #f23645 !important;
                    }
                    #tv-cluster-picker .tv-cp-row-no[data-safe-default="1"],
                    #tv-cluster-picker #tv-cp-confirm-cancel[data-safe-default="1"] {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-cluster-picker .tv-cp-row-no:hover,
                    #tv-cluster-picker #tv-cp-confirm-cancel:hover,
                    #tv-cluster-picker #tv-cp-dismiss:hover,
                    #tv-cluster-picker #tv-cp-sort:hover {
                        background: rgba(128,134,148,0.22) !important;
                    }
                    #tv-cluster-picker .tv-cp-tab:hover,
                    #tv-cluster-picker .tv-cp-pnl-tab:hover {
                        filter: brightness(0.92);
                    }
                    #tv-cluster-picker #tv-cp-fanout:hover {
                        background: rgba(41,98,255,0.14) !important;
                    }
                    #tv-crosshair-quick-rail button,
                    #tv-mobile-order-hud button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-crosshair-quick-rail button:active,
                    #tv-mobile-order-hud button:active {
                        transform: scale(0.95) !important;
                        filter: brightness(0.93);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-btn,
                    #tv-mobile-order-hud .tv-mob-tap-act {
                        border: 1px solid var(--tv-cqr-brd);
                        background: var(--tv-cqr-bg);
                        color: var(--tv-cqr-fg);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-btn:hover,
                    #tv-mobile-order-hud .tv-mob-tap-act:hover {
                        background: var(--tv-cqr-fg) !important;
                        border-color: var(--tv-cqr-fg) !important;
                        color: #ffffff !important;
                        box-shadow: 0 1px 4px rgba(15,23,42,0.22);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-x:hover,
                    #tv-mobile-order-hud #tv-mob-tap-x:hover {
                        background: rgba(128,134,148,0.22) !important;
                    }
                    #tv-mobile-order-hud::-webkit-scrollbar {
                        display: none;
                    }
                `;
                if (!prevCardCss) document.head.appendChild(cardCss);
            }
        } catch (_) {}
    }

    function _getMobileViewportMetrics(ui) {
        const vw = window.innerWidth || 1200;
        const vh = window.innerHeight || 800;
        const vv = window.visualViewport;
        const kbInset = vv ? Math.max(0, Math.round(vh - (vv.offsetTop + vv.height))) : 0;
        const dockEl = window.TVBottomDock && window.TVBottomDock.root;
        const dockH = (dockEl && typeof dockEl.getBoundingClientRect === 'function')
            ? Math.max(0, Math.round(dockEl.getBoundingClientRect().height))
            : 36;
        const bottomOffset = kbInset > 60 ? (kbInset + 6) : (Math.max(36, dockH) + 8);
        const isCoarse = Boolean(typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
        return {
            vw,
            vh,
            dockH,
            kbInset,
            bottomOffset,
            isCoarse,
            isMobileLayout: vw <= 680,
            isTouchMode: Boolean((ui && ui._touchHoverPinned) || (ui && ui._isTouchConfirmNoFocus && ui._isTouchConfirmNoFocus()) || isCoarse)
        };
    }

    function _bindMobileVisualViewport(ui) {
        if (window._tvMobVvBound || !window.visualViewport) return;
        window._tvMobVvBound = true;
        const onVv = () => {
            const mgr = window.TradeUI || ui;
            if (!mgr) return;
            const bar = document.getElementById('tv-target-confirm-bar');
            if (bar && mgr._pendingTargetConfirm && typeof mgr._positionTargetConfirmBar === 'function') {
                mgr._positionTargetConfirmBar(bar, mgr._pendingTargetConfirm);
            }
            if (mgr._touchHoverPinned && !mgr._pendingTargetConfirm) {
                syncMobileOrderHud(mgr);
            }
            window.TVDraftOrderModes?.repositionHybridPopover?.(mgr);
        };
        try {
            window.visualViewport.addEventListener('resize', onVv);
            window.visualViewport.addEventListener('scroll', onVv);
        } catch (_) {}
    }

    function _isYBandClearOfOrders(ui, docRef, localY) {
        try {
            if (!ui || !Number.isFinite(localY)) return false;
            if (typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return true;
            for (const [, d] of ui._getAllChartGroupEntries()) {
                if (!d || d.destroyed) continue;
                for (const ad of [d.posLine, d.line, d.tpLine, d.slLine, d.dynSlLine, d.tpArmLine, d.slArmLine]) {
                    if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                    const m = ui._getLineCanvasHitMetrics(ad);
                    if (!m) continue;
                    if (Number.isFinite(m.y) && Math.abs(localY - m.y) <= 22) return false;
                    const c = m.cache;
                    if (c && Number.isFinite(c.top) && Number.isFinite(c.bottom) && localY >= c.top - 10 && localY <= c.bottom + 10) return false;
                }
            }
        } catch (_) {}
        return true;
    }

    function _computeQuickAxisActionsAtPrice(ui, rawPrice) {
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
        const isHybrid = Boolean(window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(sym));
        const isNet = Boolean(!isHybrid && window.TradingEngine && typeof window.TradingEngine.isNettingMode === 'function' && window.TradingEngine.isNettingMode(sym));
        const mode = isHybrid ? 'hybrid' : (isNet ? 'net' : 'hedge');
        const actions = [];

        if (isHybrid) {
            const dirLock = buyLots > 1e-6 ? 'BUY' : (sellLots > 1e-6 ? 'SELL' : null);
            if (totalOpenLots > 1e-6 && symPos[0]) {
                let sum = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
                    ? window.TradingEngine.getExitPoolSummary(sym, symPos[0].account_id)
                    : null;
                if (!sum || !(Number(sum.totalOpenLots || 0) > 1e-6)) {
                    const sumClean = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
                        ? window.TradingEngine.getExitPoolSummary(cleanSym)
                        : null;
                    if (sumClean && Number(sumClean.totalOpenLots || 0) > 1e-6) sum = sumClean;
                }
                if (!sum || !(Number(sum.totalOpenLots || 0) > 1e-6)) {
                    const fallbackMts = (window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
                        ? (window.TradingEngine.getMergedTargets(cleanSym) || [])
                        : [];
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
                const isTpZone = posSide === 'BUY' ? (price > mid) : (price < mid);
                const isSlZone = posSide === 'BUY' ? (price < mid) : (price > mid);
                const freeTp = Number(sum?.tp?.remainingFreeLots || 0);
                const freeSl = Number(sum?.sl?.remainingFreeLots || 0);
                const tpEntries = Array.isArray(sum?.tp?.entries) ? sum.tp.entries : [];
                const slEntries = Array.isArray(sum?.sl?.entries) ? sum.sl.entries : [];
                const boltSvg = (window.TVOrderUI && window.TVOrderUI.svgSized && window.TVOrderUI.svgSized('bolt', 9)) || (window.TVOrderUI && window.TVOrderUI.ICONS && window.TVOrderUI.ICONS.bolt) || '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true" style="flex-shrink:0;"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>';
                if (isTpZone) {
                    if (freeTp > 1e-6) {
                        actions.push({ id: 'pool_tp', kind: 'pool', role: 'tp', lots: freeTp, label: `+${fmtQ(freeTp)}`, title: `Add Pool TP (${fmtQ(freeTp)}) @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: symPos[0] });
                    } else if (tpEntries.length > 0 && Number(tpEntries[0].lots || 0) > 1e-6) {
                        actions.push({ id: 'pool_split_tp', kind: 'pool_split', role: 'tp', poolEntry: tpEntries[0], label: '÷TP', title: `Split TP Pool to @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: symPos[0] });
                    }
                }
                if (isSlZone) {
                    if (freeSl > 1e-6) {
                        actions.push({ id: 'pool_sl', kind: 'pool', role: 'sl', lots: freeSl, label: `+${fmtQ(freeSl)}`, title: `Add Pool SL (${fmtQ(freeSl)}) @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: symPos[0] });
                        actions.push({ id: 'pool_dyn', kind: 'pool', role: 'dyn_sl', lots: freeSl, useDyn: true, iconHtml: boltSvg, label: `${fmtQ(freeSl)}`, title: `Add Pool Dyn SL (${fmtQ(freeSl)}) @ ${price.toFixed(dec)}`, color: '#8b5cf6', subjectPos: symPos[0] });
                    } else if (slEntries.length > 0 && Number(slEntries[0].lots || 0) > 1e-6) {
                        actions.push({ id: 'pool_split_sl', kind: 'pool_split', role: 'sl', poolEntry: slEntries[0], label: '÷SL', title: `Split SL Pool to @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: symPos[0] });
                    }
                }
            }
            if (!dirLock || dirLock === 'BUY') {
                actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY ${price < mid ? 'Limit' : 'Stop'} @ ${price.toFixed(dec)}`, color: '#2962ff' });
            }
            if (!dirLock || dirLock === 'SELL') {
                actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL ${price > mid ? 'Limit' : 'Stop'} @ ${price.toFixed(dec)}`, color: '#f23645' });
            }
        } else if (isNet) {
            if (symPos.length > 0) {
                const netPos = symPos[0];
                const posSide = String(netPos.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                const isTpZone = posSide === 'BUY' ? (price > mid) : (price < mid);
                const isSlZone = posSide === 'BUY' ? (price < mid) : (price > mid);
                const hasTp = Number(netPos.tp || 0) > 0;
                const hasSl = Number(netPos.sl || 0) > 0;
                if (isTpZone) {
                    if (!hasTp) {
                        actions.push({ id: 'net_tp', kind: 'target', role: 'tp', label: '+', title: `Set TP @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                    } else if (Number(netPos.lots || 0) >= 2) {
                        actions.push({ id: 'net_split_tp', kind: 'split', role: 'tp', label: '÷TP', title: `Add Split TP leg @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: netPos });
                    }
                }
                if (isSlZone) {
                    if (!hasSl) {
                        actions.push({ id: 'net_sl', kind: 'target', role: 'sl', label: '+', title: `Set SL @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    } else if (Number(netPos.lots || 0) >= 2) {
                        actions.push({ id: 'net_split_sl', kind: 'split', role: 'sl', label: '÷SL', title: `Add Split SL leg @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: netPos });
                    }
                    actions.push({ id: 'net_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: (window.TVOrderUI && window.TVOrderUI.svgSized && window.TVOrderUI.svgSized('bolt', 9)) || (window.TVOrderUI && window.TVOrderUI.ICONS && window.TVOrderUI.ICONS.bolt) || '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true" style="flex-shrink:0;"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>', label: '', title: `Set Dynamic SL @ ${price.toFixed(dec)}`, color: '#8b5cf6', subjectPos: netPos });
                }
            }
            if (price <= mid) {
                actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Limit @ ${price.toFixed(dec)}`, color: '#2962ff' });
                actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Stop @ ${price.toFixed(dec)}`, color: '#f23645' });
            } else {
                actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Limit @ ${price.toFixed(dec)}`, color: '#f23645' });
                actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Stop @ ${price.toFixed(dec)}`, color: '#2962ff' });
            }
        } else {
            // Hedge mode: both sides open freely + offer TP/SL if open positions share one side and one lacks a target
            if (symPos.length > 0 && ((buyLots > 1e-6 && sellLots <= 1e-6) || (sellLots > 1e-6 && buyLots <= 1e-6))) {
                const oneSide = buyLots > 1e-6 ? 'BUY' : 'SELL';
                const isTpZone = oneSide === 'BUY' ? (price > mid) : (price < mid);
                const isSlZone = oneSide === 'BUY' ? (price < mid) : (price > mid);
                const missTp = symPos.find(p => !(Number(p.tp || 0) > 0));
                const missSl = symPos.find(p => !(Number(p.sl || 0) > 0));
                if (isTpZone && missTp) actions.push({ id: 'hedge_tp', kind: 'target', role: 'tp', label: '+', title: `Set TP for #${missTp.ticket} @ ${price.toFixed(dec)}`, color: '#089981', subjectPos: missTp });
                if (isSlZone && missSl) {
                    actions.push({ id: 'hedge_sl', kind: 'target', role: 'sl', label: '+', title: `Set SL for #${missSl.ticket} @ ${price.toFixed(dec)}`, color: '#f97316', subjectPos: missSl });
                    actions.push({ id: 'hedge_dyn', kind: 'dyn', role: 'dyn_sl', useDyn: true, iconHtml: (window.TVOrderUI && window.TVOrderUI.svgSized && window.TVOrderUI.svgSized('bolt', 9)) || (window.TVOrderUI && window.TVOrderUI.ICONS && window.TVOrderUI.ICONS.bolt) || '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true" style="flex-shrink:0;"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>', label: '', title: `Set Dynamic SL for #${missSl.ticket}`, color: '#8b5cf6', subjectPos: missSl });
                }
            }
            if (price <= mid) {
                actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Limit @ ${price.toFixed(dec)}`, color: '#2962ff' });
                actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Stop @ ${price.toFixed(dec)}`, color: '#f23645' });
            } else {
                actions.push({ id: 'draft_sell', kind: 'draft', side: 'SELL', label: 'S', title: `Draft SELL Limit @ ${price.toFixed(dec)}`, color: '#f23645' });
                actions.push({ id: 'draft_buy', kind: 'draft', side: 'BUY', label: 'B', title: `Draft BUY Stop @ ${price.toFixed(dec)}`, color: '#2962ff' });
            }
        }
        return { price, formattedPx: price.toFixed(dec), dec, mode, sym, cleanSym, ask, bid, mid, actions };
    }

    function isOpenDraftConfirmPending(ui) {
        const p = ui && ui._pendingTargetConfirm;
        return Boolean(p && p.status === 'idle' && (String(p.ticket) === '__DRAFT__' || (p.ord && p.ord.isDraft)));
    }

    function maybeHandleDraftChartClickStart(ui, e) {
        if (!ui) return;
        ui._pendingDraftEmptyClick = null;
        if (!e || e.button !== 0 || e.altKey || (typeof ui._isMainChartCanvasTarget === 'function' && !ui._isMainChartCanvasTarget(e.target))) return;
        if (!isOpenDraftConfirmPending(ui)) return;
        const rect = typeof e.target.getBoundingClientRect === 'function' ? e.target.getBoundingClientRect() : null;
        const lx = rect ? (e.clientX - rect.left) : NaN;
        const ly = rect ? (e.clientY - rect.top) : NaN;
        const draftData = ui.nativeOrderLines ? ui.nativeOrderLines.get('__DRAFT__') : null;
        if (draftData && rect && Number.isFinite(lx) && Number.isFinite(ly) && typeof ui._getLineCanvasHitMetrics === 'function') {
            for (const ad of [draftData.line, draftData.tpLine, draftData.slLine, draftData.dynSlLine]) {
                if (!ad) continue;
                const m = ui._getLineCanvasHitMetrics(ad);
                if (!m) continue;
                if (Number.isFinite(m.y) && Math.abs(ly - m.y) <= 10) return;
                const c = m.cache;
                if (c && Number.isFinite(c.top) && Number.isFinite(c.bottom) && ly >= c.top - 6 && ly <= c.bottom + 6 && lx >= c.left - 4 && lx <= c.right + 4) {
                    return;
                }
            }
        }
        ui._pendingDraftEmptyClick = { x: e.clientX, y: e.clientY };
    }

    function maybeHandleDraftChartClickEnd(ui, e) {
        if (!ui) return false;
        const start = ui._pendingDraftEmptyClick;
        ui._pendingDraftEmptyClick = null;
        if (!start || !e || e.button !== 0) return false;
        if (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return false;
        if (!isOpenDraftConfirmPending(ui)) return false;
        if (Math.hypot((e.clientX || 0) - start.x, (e.clientY || 0) - start.y) >= 6) return false;
        if (typeof ui._dismissTargetConfirmBar === 'function') {
            ui._dismissTargetConfirmBar({ revert: false });
        }
        return true;
    }

    function executeQuickAxisAction(ui, ctx, act) {
        if (!ui || !ctx || !act) return false;
        hideCrosshairQuickRail(ui);
        if (ui._mobTapQuickCtx) {
            ui._mobTapQuickCtx = null;
            hideMobileOrderHud(ui);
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
            if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.openHybridManageMergedTarget === 'function') {
                window.TVDraftOrderModes.openHybridManageMergedTarget(ui, act.poolEntry, null, {
                    explicit: true,
                    openSplit: true,
                    seedSplitPrice: ctx.price
                });
                return true;
            }
            return false;
        }
        if (act.kind === 'pool') {
            return _queueHybridPoolCreateConfirm(ui, pos, entryData, act.useDyn ? 'sl' : act.role, ctx.price, { useDyn: Boolean(act.useDyn) });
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
                const halfL = Math.max(1, Math.round((Number(pos.lots || 2) / 2) * 1e6) / 1e6);
                ui._pendingTargetConfirm.netSplitLots = typeof ui._snapLotsToSpec === 'function' ? ui._snapLotsToSpec(halfL, pos.symbol) : halfL;
                if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
            }
            return true;
        }
        return false;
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

    function syncCrosshairQuickRail(ui, e, iframeDoc, targetCanvas, opts) {
        try {
            if (!ui || !e || typeof document === 'undefined') return false;
            const m = _getMobileViewportMetrics(ui);
            const isTouchTap = Boolean(opts && opts.touchTap);
            if (ui._tvChartScrolling || (!isTouchTap && (m.isMobileLayout || m.isTouchMode))) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const railExisting = document.getElementById('tv-crosshair-quick-rail');
            const fromParent = Boolean(opts && opts.fromParentDoc);
            const inRail = Boolean(fromParent || ui._isPointerInCrosshairRail || (railExisting && railExisting.style.display !== 'none' && railExisting.matches && railExisting.matches(':hover')));
            if (!isTouchTap && !fromParent && inRail && ui._isPointerInCrosshairRail) {
                return true;
            }
            if (ui._mouseIsDownInChart || ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated) || ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const pk = document.getElementById('tv-cluster-picker');
            const hm = document.getElementById('tv-hybrid-merge-popover');
            if ((pk && pk.style.display !== 'none') || (hm && hm.style.display !== 'none')) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            if (window.TVDraftOrderModes && ((typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                || (typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool(e)))) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            const iframeEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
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

            const iframeClientX = fromParent ? (e.clientX - ifRect.left) : (Number.isFinite(e.clientX) ? e.clientX : cvRect.left + cvRect.width * 0.5);
            const iframeClientY = fromParent ? (e.clientY - ifRect.top) : e.clientY;
            const localX = iframeClientX - cvRect.left;
            const localY = iframeClientY - cvRect.top;
            const maxRightSlack = inRail ? 12 : 0;
            if (localX < 0 || localX > cvRect.width + maxRightSlack || localY < 24 || localY > cvRect.height - 24) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            if (!inRail && !_isYBandClearOfOrders(ui, docRef, localY)) {
                hideCrosshairQuickRail(ui);
                return false;
            }

            if (!isTouchTap && fromParent && cv && typeof cv.dispatchEvent === 'function' && !(e.buttons)) {
                const docWin = (docRef && docRef.defaultView) || (cv.ownerDocument && cv.ownerDocument.defaultView);
                if (docWin && typeof docWin.MouseEvent === 'function') {
                    ui._tvRailForwardingMove = true;
                    try {
                        cv.dispatchEvent(new docWin.MouseEvent('mousemove', {
                            clientX: iframeClientX,
                            clientY: iframeClientY,
                            bubbles: true,
                            cancelable: false,
                            view: docWin
                        }));
                    } catch (_) {} finally {
                        ui._tvRailForwardingMove = false;
                    }
                }
            }

            const px = typeof ui._getMainChartPriceAtClientY === 'function' ? ui._getMainChartPriceAtClientY(cv, iframeClientY) : null;
            const ctx = px > 0 ? _computeQuickAxisActionsAtPrice(ui, px) : null;
            if (!ctx || !ctx.actions || ctx.actions.length === 0) {
                hideCrosshairQuickRail(ui);
                return false;
            }
            ensureConfirmCardCss();
            const vw = m.vw || window.innerWidth || 1280;
            const vh = m.vh || window.innerHeight || 800;
            const railH = isTouchTap ? 24 : 20;
            const rightPx = Math.max(isTouchTap ? 6 : 8, Math.round(vw - (ifRect.left + cvRect.right) + 4));
            const rawTop = Math.round(ifRect.top + cvRect.top + localY - Math.round(railH / 2));
            const minTop = Math.round(ifRect.top + cvRect.top + 24);
            const maxTop = Math.max(minTop, Math.round(vh - (isTouchTap ? (m.bottomOffset + railH + 4) : (railH + 24))));
            const topPx = Math.max(minTop, Math.min(maxTop, rawTop));

            let rail = railExisting;
            if (!rail) {
                rail = document.createElement('div');
                rail.id = 'tv-crosshair-quick-rail';
                rail.setAttribute('role', 'toolbar');
                rail.setAttribute('aria-label', 'Crosshair quick trade & pool actions');
                document.body.appendChild(rail);
            }
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const bgCol = isDark ? 'rgba(26,30,40,0.95)' : 'rgba(255,255,255,0.97)';
            const textCol = isDark ? '#d1d4dc' : '#131722';
            const mutedCol = isDark ? '#94a3b8' : '#64748b';
            const hairCol = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.11)';
            const fontStack = (window.TVOrderUI && window.TVOrderUI.FONT_STACK) || "-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter','Trebuchet MS',Roboto,sans-serif";
            const themeKey = isDark ? 'dark' : 'light';
            const actSig = `${themeKey}:${isTouchTap ? 'mob' : 'desk'}::${ctx.actions.map(a => `${a.id}:${a.label}:${a.color}`).join('|')}`;
            rail.setAttribute('data-theme', themeKey);
            rail._tvTouchTapMode = isTouchTap;
            const btnH = isTouchTap ? 18 : 15;
            const btnFs = isTouchTap ? 10 : 9.5;
            rail.style.cssText = `position:fixed;right:${rightPx}px;top:${topPx}px;max-width:calc(100vw - 12px);z-index:${isTouchTap ? 10045 : 23};height:${railH}px;padding:0 3px;display:inline-flex;align-items:center;gap:3px;border:1px solid ${hairCol};border-radius:4px;background:${bgCol};color:${textCol};font-family:${fontStack};font-size:${btnFs}px;font-weight:700;box-shadow:${isDark ? '0 2px 10px rgba(0,0,0,0.44)' : '0 2px 8px rgba(15,23,42,0.13)'};backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);user-select:none;box-sizing:border-box;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;white-space:nowrap;touch-action:manipulation;`;
            ui._crosshairQuickCtx = ctx;
            if (isTouchTap) {
                ui._mobTapQuickCtx = ctx;
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                hideMobileOrderHud(ui, { keepTapQuickCtx: true });
            }

            if (rail._tvActSig !== actSig || !rail.querySelector('.tv-cqr-btns')) {
                rail._tvActSig = actSig;
                const dismissHtml = isTouchTap
                    ? `<button type="button" class="tv-cqr-x" aria-label="Dismiss" style="width:${btnH}px;height:${btnH}px;padding:0;border:none;border-radius:3px;background:${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)'};color:${mutedCol};font-size:10px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;touch-action:manipulation;">&#10005;</button>`
                    : '';
                rail.innerHTML = `<span class="tv-cqr-px" style="color:${mutedCol};font-variant-numeric:tabular-nums;font-size:${btnFs}px;font-weight:700;padding:0 3px 0 1px;border-right:1px solid ${hairCol};line-height:${btnH - 2}px;flex-shrink:0;">${ctx.formattedPx}</span><span class="tv-cqr-btns" style="display:inline-flex;align-items:center;gap:2.5px;flex-shrink:0;">${ctx.actions.map((a, idx) =>
                    `<button type="button" class="tv-cqr-btn" data-idx="${idx}" data-id="${a.id}" aria-label="${a.title || a.label}" style="--tv-cqr-fg:${a.color};--tv-cqr-bg:${a.color}16;--tv-cqr-brd:${a.color}55;height:${btnH}px;min-width:${isTouchTap ? 20 : 17}px;padding:0 ${a.label ? (isTouchTap ? '5px' : '4.5px') : '3.5px'};border-radius:3px;font-size:${btnFs}px;font-weight:800;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:2px;cursor:pointer;white-space:nowrap;touch-action:manipulation;">${a.iconHtml ? `<span style="display:inline-flex;align-items:center;">${a.iconHtml}</span>` : ''}${a.label ? `<span>${a.label}</span>` : ''}</button>`
                ).join('')}${dismissHtml}</span>`;
                rail.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
                    btn.onmousedown = (ev) => {
                        if (ev) ev.stopPropagation();
                    };
                    btn.onclick = (ev) => {
                        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                        const idx = Number(btn.getAttribute('data-idx'));
                        const actId = btn.getAttribute('data-id');
                        let liveCtx = ui._crosshairQuickCtx;
                        try {
                            if (!rail._tvTouchTapMode && ev && Number.isFinite(ev.clientY) && ev.clientY > 0) {
                                const curIfEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                                const curDoc = ui._crosshairQuickIframeDoc || (curIfEl && curIfEl.contentDocument);
                                const curCv = ui._crosshairQuickCanvas || (curDoc && typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(curDoc) : null);
                                if (curCv && typeof ui._getMainChartPriceAtClientY === 'function') {
                                    const curIfR = curIfEl && typeof curIfEl.getBoundingClientRect === 'function' ? curIfEl.getBoundingClientRect() : { left: 0, top: 0 };
                                    const livePx = ui._getMainChartPriceAtClientY(curCv, ev.clientY - curIfR.top);
                                    const freshCtx = livePx > 0 ? _computeQuickAxisActionsAtPrice(ui, livePx) : null;
                                    if (freshCtx && Array.isArray(freshCtx.actions) && freshCtx.actions.some(a => a.id === actId)) {
                                        liveCtx = freshCtx;
                                    }
                                }
                            }
                        } catch (_) {}
                        const act = (liveCtx && Array.isArray(liveCtx.actions))
                            ? (liveCtx.actions.find(a => a.id === actId) || liveCtx.actions[idx])
                            : null;
                        if (act) executeQuickAxisAction(ui, liveCtx, act);
                    };
                });
                const xBtn = rail.querySelector('.tv-cqr-x');
                if (xBtn) {
                    xBtn.onclick = (ev) => {
                        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                        if (ui) ui._mobTapQuickCtx = null;
                        hideCrosshairQuickRail(ui);
                    };
                }
            } else {
                const pxSpan = rail.querySelector('.tv-cqr-px');
                if (pxSpan) pxSpan.textContent = ctx.formattedPx;
                rail.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
                    const idx = Number(btn.getAttribute('data-idx'));
                    const act = ctx.actions[idx];
                    if (act) btn.setAttribute('aria-label', act.title || act.label);
                    if (btn.hasAttribute && btn.hasAttribute('title')) btn.removeAttribute('title');
                });
            }
            if (!rail._tvRailBound) {
                rail._tvRailBound = true;
                rail.onmouseenter = () => {
                    if (!rail._tvTouchTapMode) ui._isPointerInCrosshairRail = true;
                };
                rail.onmousemove = (ev) => {
                    if (rail._tvTouchTapMode) return;
                    ui._isPointerInCrosshairRail = true;
                    if (ev && !ev._tvRailHandled) {
                        ev._tvRailHandled = true;
                        syncCrosshairQuickRail(ui, ev, ui._crosshairQuickIframeDoc, ui._crosshairQuickCanvas, { fromParentDoc: true });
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

    function showMobileEmptyTapHud(ui, targetCanvas, clientY, iframeDoc) {
        try {
            if (!ui || typeof document === 'undefined' || ui._tvChartScrolling) return false;
            _bindMobileVisualViewport(ui);
            return syncCrosshairQuickRail(ui, { target: targetCanvas, clientY }, iframeDoc, targetCanvas, { touchTap: true });
        } catch (_) {
            return false;
        }
    }

    function hideMobileOrderHud(ui, opts = null) {
        const hud = document.getElementById('tv-mobile-order-hud');
        if (hud) hud.style.display = 'none';
        if (ui) {
            ui._mobHudTicket = null;
            if (!(opts && opts.keepTapQuickCtx)) {
                ui._mobTapQuickCtx = null;
                const rail = document.getElementById('tv-crosshair-quick-rail');
                if (rail && rail._tvTouchTapMode) hideCrosshairQuickRail(ui);
            }
        }
    }

    function syncMobileClusterHud(ui, bundle, m) {
        ensureConfirmCardCss();
        _bindMobileVisualViewport(ui);

        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const sideColor = bundle.accent || (bundle.isBuy ? '#2962ff' : '#f23645');
        const bgCol = isDark ? 'rgba(26,30,40,0.97)' : 'rgba(255,255,255,0.98)';
        const textCol = isDark ? '#e2e8f0' : '#131722';
        const mutedCol = isDark ? '#8b92a5' : '#64748b';
        const hairCol = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)';
        const sym = (bundle.members[0] && bundle.members[0].pos && bundle.members[0].pos.symbol) || ui.currentSymbol;
        const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2;
        const signedLots = `${bundle.isBuy ? '+' : '-'}${bundle.totalLots}`;
        const sideLbl = _formatClusterRoleTag(bundle, bundle.isBuy ? 'BUY ORD' : 'SELL ORD')
            || (bundle.isPending ? (bundle.isBuy ? 'BUY ORD' : 'SELL ORD') : (bundle.isBuy ? 'BUY' : 'SELL'));
        const totPnlVal = (bundle.hasMixedRoles || bundle.role === 'tp' || bundle.role === 'sl' || bundle.role === 'dyn')
            ? (bundle.hasMixedRoles ? sumClusterTargetPnl(ui, bundle, bundle.role) : (ui._sumClusterTargetPnl ? ui._sumClusterTargetPnl(bundle, bundle.role) : 0))
            : Number(bundle.totalPnl || 0);
        const cSymMob = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
        const totPnlStr = bundle.isPending
            ? `${bundle.count} Pending`
            : `${totPnlVal >= 0 ? '+' : '-'}${cSymMob}${Math.abs(totPnlVal).toFixed(2)}`;
        const totPnlCol = bundle.isPending ? mutedCol : (totPnlVal >= 0 ? '#089981' : '#f23645');
        const cardW = Math.max(260, Math.min(m.vw - 12, 440));

        let hud = document.getElementById('tv-mobile-order-hud');
        if (!hud) {
            hud = document.createElement('div');
            hud.id = 'tv-mobile-order-hud';
            hud.setAttribute('role', 'region');
            hud.setAttribute('aria-label', 'Clustered order controls');
            document.body.appendChild(hud);
        }
        hud.style.cssText = `
            position: fixed;
            left: 50%;
            transform: translateX(-50%);
            bottom: calc(${m.bottomOffset}px + env(safe-area-inset-bottom, 0px));
            width: ${cardW}px;
            max-width: calc(100vw - 12px);
            z-index: 10045;
            display: block;
            background: ${bgCol};
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border: 1px solid ${sideColor}66;
            border-top: 2.5px solid ${sideColor};
            border-radius: 14px;
            box-shadow: ${isDark ? '0 10px 28px rgba(0,0,0,0.52)' : '0 8px 24px rgba(15,23,42,0.16)'};
            color: ${textCol};
            font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
            overflow: hidden;
            box-sizing: border-box;
            -webkit-tap-highlight-color: transparent;
        `;

        if (String(ui._mobLastClusterKey || '') !== String(bundle.key)) {
            ui._mobLastClusterKey = bundle.key;
            ui._clusterSideFilter = 'all';
            ui._clusterPnlFilter = 'all';
            ui._clusterSortMode = 'default';
            ui._clusterSearchText = '';
        }
        const mobFRes = _filterAndSortClusterMembers(ui, bundle);
        const canMobFilterPend = Boolean(bundle.isUniversal && bundle.pendingCount > 0 && bundle.execCount > 0);
        const mobFilter = mobFRes.curFilter;
        ui._clusterSideFilter = mobFilter;
        const mobFilteredMembers = mobFRes.members;
        const mobActionBundle = mobFRes.bundle;

        const mobFreeCache = new Map();
        const getMobPoolFree = (mt) => {
            if (!mt || !mt.symbol) return 0;
            const sk = `${mt.symbol}:${mt.role}`;
            if (mobFreeCache.has(sk)) return mobFreeCache.get(sk);
            const sum = window.TradingEngine?.getExitPoolSummary?.(mt.symbol);
            const free = sum && sum[mt.role] ? Math.max(0, Math.round(Number(sum[mt.role].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
            mobFreeCache.set(sk, free);
            return free;
        };
        const rowsHtml = mobFilteredMembers.map((mem) => {
            const p = mem.pos || {};
            const mRole = _getMemberRole(bundle, mem);
            const memKey = _getMemberKey(bundle, mem);
            const memBuy = mem.isBuy != null ? Boolean(mem.isBuy) : String(p.type || 'BUY').toUpperCase().includes('BUY');
            const memCol = mRole === 'tp' ? '#089981' : (mRole === 'sl' ? '#f97316' : (mRole === 'dyn' ? '#8b5cf6' : (memBuy ? '#2962ff' : '#f23645')));
            const isPoolMobRow = Boolean(mem.data && mem.data.isMergedTargetEntry && mem.data.mergedTarget);
            const poolMtMob = isPoolMobRow ? mem.data.mergedTarget : null;
            const rawT = String(mem.ticket || '');
            const isNetSplitMobRow = Boolean(mem.data && mem.data.isPendingOrderData && mem.data.ord && mem.data.ord.reduceOnly && (mem.data.ord.netExitRole === 'tp' || mem.data.ord.netExitRole === 'sl'));
            const shortT = isPoolMobRow ? `POOL ${mRole.toUpperCase()}` : (isNetSplitMobRow ? `SPLIT ${mRole.toUpperCase()}` : `#${rawT.length > 4 ? rawT.slice(-4) : rawT}`);
            const mLots = (isPoolMobRow || isNetSplitMobRow) ? String(Number((poolMtMob ? poolMtMob.lots : p.lots) || 0)) : `${memBuy ? '+' : '-'}${Number(p.lots || 0)}`;
            const meta = _getClusterRoleMeta(ui, bundle, mem, dec);
            const protHtml = _getClusterRowProtTagsHtml(ui, bundle, mem, dec, isDark);
            const isTgtRole = mRole === 'tp' || mRole === 'sl' || mRole === 'dyn';
            const subLineMob = (!isTgtRole && protHtml)
                ? `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding-left:15px;">${protHtml}</div>`
                : '';
            const inlineTagMob = (isTgtRole && protHtml) ? protHtml : '';
            const freePoolMob = isPoolMobRow ? getMobPoolFree(poolMtMob) : 0;
            const poolRowBtns = isPoolMobRow
                ? `<span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                    ${freePoolMob > 1e-6 ? `<button type="button" class="tv-mob-row-pooladd" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" style="height:26px;padding:0 7px;border:1px solid rgba(124,58,237,0.45);border-radius:6px;background:rgba(124,58,237,0.12);color:#7c3aed;font-size:11px;font-weight:800;cursor:pointer;touch-action:manipulation;">+${Number.isInteger(freePoolMob) ? freePoolMob : Number(freePoolMob.toFixed(4))}</button>` : ''}
                    <button type="button" class="tv-mob-row-poolmanage" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" style="height:26px;padding:0 8px;border:1px solid ${memCol}66;border-radius:6px;background:${memCol}16;color:${memCol};font-size:11px;font-weight:800;cursor:pointer;touch-action:manipulation;">Manage</button>
                </span>`
                : '';
            return `
                <div class="tv-mob-cluster-row" role="button" tabindex="0" data-mkey="${memKey}" data-ticket="${rawT}" data-role="${mRole}" style="width:100%;min-height:44px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border:none;border-top:1px solid ${hairCol};background:transparent;color:${textCol};font-size:13px;cursor:pointer;text-align:left;touch-action:manipulation;box-sizing:border-box;">
                    <span style="display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 auto;">
                        <span style="display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;">
                            <span style="width:8px;height:8px;border-radius:999px;background:${memCol};flex-shrink:0;"></span>
                            <span style="font-weight:800;font-variant-numeric:tabular-nums;${isPoolMobRow ? `color:${memCol};` : ''}">${shortT}</span>
                            <span style="color:${memCol};font-weight:700;font-variant-numeric:tabular-nums;">${mLots}</span>
                            <span style="color:${mutedCol};font-variant-numeric:tabular-nums;">${meta.sub}</span>
                            ${inlineTagMob}
                            ${poolRowBtns}
                        </span>
                        ${subLineMob}
                    </span>
                    <span style="font-weight:800;color:${meta.valCol};font-variant-numeric:tabular-nums;white-space:nowrap;">${meta.val} &#8250;</span>
                </div>
            `;
        }).join('');

        const mobTabStyle = (k, col) => {
            const on = mobFilter === k;
            return `flex:1 1 0;min-height:36px;border:1px solid ${on ? col : hairCol};border-radius:8px;background:${on ? `${col}1e` : 'transparent'};color:${on ? col : mutedCol};font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;white-space:nowrap;`;
        };
        const mobTabsHtml = (bundle.isMixed || canMobFilterPend || mobFRes.showExtra)
            ? `<div style="display:flex;flex-direction:column;gap:5px;padding:0 10px 8px;">
                ${(bundle.isMixed || canMobFilterPend) ? `<div style="display:flex;align-items:center;gap:6px;">
                    <button type="button" class="tv-mob-cluster-tab" data-filter="all" style="${mobTabStyle('all', textCol)}">All &#215;${bundle.count}</button>
                    ${bundle.isMixed ? `<button type="button" class="tv-mob-cluster-tab" data-filter="buy" style="${mobTabStyle('buy', '#2962ff')}">+${bundle.buyLots} &#215;${bundle.buyCount}</button>` : ''}
                    ${bundle.isMixed ? `<button type="button" class="tv-mob-cluster-tab" data-filter="sell" style="${mobTabStyle('sell', '#f23645')}">-${bundle.sellLots} &#215;${bundle.sellCount}</button>` : ''}
                    ${canMobFilterPend ? `<button type="button" class="tv-mob-cluster-tab" data-filter="pending" style="${mobTabStyle('pending', '#6366f1')}">Pend &#215;${bundle.pendingCount}</button>` : ''}
                </div>` : ''}
                ${mobFRes.showExtra ? `<div style="display:flex;align-items:center;gap:6px;">
                    ${bundle.execCount > 0 ? `<button type="button" class="tv-mob-pnl-tab" data-pnl="win" style="${mobTabStyle(mobFRes.pnlFilter === 'win' ? mobFilter : '__no', '#089981')};min-height:30px;font-size:11px;${mobFRes.pnlFilter === 'win' ? 'border-color:#089981;background:#0899811e;color:#089981;' : ''}">+Win &#215;${mobFRes.winCount}</button>` : ''}
                    ${bundle.execCount > 0 ? `<button type="button" class="tv-mob-pnl-tab" data-pnl="loss" style="${mobTabStyle('__no', '#f23645')};min-height:30px;font-size:11px;${mobFRes.pnlFilter === 'loss' ? 'border-color:#f23645;background:#f236451e;color:#f23645;' : ''}">-Loss &#215;${mobFRes.lossCount}</button>` : ''}
                    <button type="button" id="tv-mob-sort-btn" style="${mobTabStyle('__no', sideColor)};min-height:30px;font-size:11px;${mobFRes.sortMode !== 'default' ? `border-color:${sideColor};background:${sideColor}1e;color:${sideColor};` : ''}">${mobFRes.sortMode === 'pnl_desc' ? 'P&amp;L &#8595;' : (mobFRes.sortMode === 'pnl_asc' ? 'P&amp;L &#8593;' : 'Sort &#8597;')}</button>
                </div>` : ''}
            </div>`
            : '';

        const mobBadgeHtml = bundle.isMixed
            ? `<span style="font-size:12.5px;font-weight:800;">Grouped${(bundle.hasMixedRoles || bundle.role !== 'pos') ? ' ' + sideLbl : ''}</span>`
            : (bundle.hasMixedRoles && bundle.roleCounts
                ? `<span style="padding:2px 7px;border-radius:6px;background:${sideColor};color:#fff;font-size:11px;font-weight:800;">${signedLots}</span><span style="font-size:12.5px;font-weight:800;">${sideLbl}</span>`
                : `<span style="padding:2px 7px;border-radius:6px;background:${sideColor};color:#fff;font-size:11px;font-weight:800;">${sideLbl} ${signedLots}</span><span style="font-size:12.5px;font-weight:800;">&#215;${mobActionBundle.count}</span>`);

        const mobCloseVerb = bundle.hasMixedRoles
            ? ((bundle.roles && bundle.roles.includes('pos')) ? 'Close/Clear' : 'Clear')
            : (bundle.role === 'pos' ? (mobFilter === 'pending' || mobActionBundle.isPending ? 'Cancel' : 'Close') : 'Clear');
        const mobSuffix = mobFRes.pnlFilter === 'win' ? ' Win' : (mobFRes.pnlFilter === 'loss' ? ' Loss' : (mobFilter === 'buy' ? ' Buy' : (mobFilter === 'sell' ? ' Sell' : '')));
        const mobCloseBtnText = (mobFilter !== 'all' || mobFRes.pnlFilter !== 'all')
            ? `${mobCloseVerb}${mobSuffix} &#215;${mobActionBundle.count}`
            : `${mobCloseVerb} &#215;${bundle.count}`;

        const mobPosSeedMembers = (bundle.members || []).filter(mm => mm && _getMemberRole(bundle, mm) === 'pos' && !(mm.data && mm.data.isMergedTargetEntry));
        const canMobBatchSeed = Boolean(!bundle.isMixed && !bundle.isUniversal && mobPosSeedMembers.length >= 2 && !bundle.hasMixedTypes && (bundle.role === 'pos' || bundle.role === 'ord' || mobPosSeedMembers.length >= 2));
        const isHybridMob = Boolean(window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(sym));
        const mobFreeSum = (isHybridMob && !canMobBatchSeed && window.TradingEngine?.getExitPoolSummary) ? window.TradingEngine.getExitPoolSummary(sym) : null;
        const mobFreeTp = Number(mobFreeSum?.tp?.remainingFreeLots || 0);
        const mobFreeSl = Number(mobFreeSum?.sl?.remainingFreeLots || 0);
        const mobBatchSeedHtml = canMobBatchSeed
            ? `<div style="display:flex;align-items:center;gap:6px;padding:6px 10px 4px;border-top:1px solid ${hairCol};">
                <button type="button" class="tv-mob-cluster-seed" data-seed="sl" style="flex:1 1 0;min-height:36px;border:1px solid #f9731655;border-radius:8px;background:rgba(249,115,22,0.10);color:#f97316;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">+SL &#215;${mobPosSeedMembers.length}</button>
                <button type="button" class="tv-mob-cluster-seed" data-seed="tp" style="flex:1 1 0;min-height:36px;border:1px solid #08998155;border-radius:8px;background:rgba(8,153,129,0.10);color:#089981;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">+TP &#215;${mobPosSeedMembers.length}</button>
                <button type="button" class="tv-mob-cluster-seed" data-seed="dyn_sl" style="flex:1 1 0;min-height:36px;border:1px solid #8b5cf655;border-radius:8px;background:rgba(139,92,246,0.10);color:#8b5cf6;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">&#9889; +Dyn</button>
            </div>`
            : ((mobFreeTp > 1e-6 || mobFreeSl > 1e-6)
                ? `<div style="display:flex;align-items:center;gap:6px;padding:6px 10px 4px;border-top:1px solid ${hairCol};">
                    ${mobFreeTp > 1e-6 ? `<button type="button" class="tv-mob-arm-free" data-role="tp" data-lots="${mobFreeTp}" style="flex:1 1 0;min-height:34px;border:1px solid #08998155;border-radius:8px;background:rgba(8,153,129,0.12);color:#089981;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">Tap Chart: +TP &#183; ${Number.isInteger(mobFreeTp) ? mobFreeTp : Number(mobFreeTp.toFixed(4))}</button>` : ''}
                    ${mobFreeSl > 1e-6 ? `<button type="button" class="tv-mob-arm-free" data-role="sl" data-lots="${mobFreeSl}" style="flex:1 1 0;min-height:34px;border:1px solid #f9731655;border-radius:8px;background:rgba(249,115,22,0.12);color:#f97316;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">Tap Chart: +SL &#183; ${Number.isInteger(mobFreeSl) ? mobFreeSl : Number(mobFreeSl.toFixed(4))}</button>` : ''}
                </div>`
                : '');

        hud.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 8px 12px;">
                <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        ${mobBadgeHtml}
                        <span style="font-size:12.5px;font-weight:800;color:${totPnlCol};font-variant-numeric:tabular-nums;">${totPnlStr}</span>
                    </div>
                    <span style="color:${mutedCol};font-size:11px;">${bundle.isUniversal ? 'All active &amp; pending orders · Tap any order to manage' : 'Tap an order to edit, or set TP/SL across group'}</span>
                </div>
                <button id="tv-mob-hud-dismiss" type="button" aria-label="Dismiss cluster summary" style="width:44px;height:44px;flex-shrink:0;border:none;border-radius:10px;background:${isDark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)'};color:${mutedCol};font-size:16px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;touch-action:manipulation;">&#10005;</button>
            </div>
            ${mobTabsHtml}
            <div id="tv-mob-cluster-list" style="display:flex;flex-direction:column;max-height:min(36vh, 210px);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;">${rowsHtml}</div>
            ${mobBatchSeedHtml}
            <div id="tv-mob-cluster-footer" style="display:flex;align-items:center;gap:8px;padding:8px 10px 10px;border-top:1px solid ${hairCol};">
                ${bundle.isUniversal ? '' : `<button id="tv-mob-cluster-unpack" type="button" style="flex:1.25 1 0;min-height:44px;border:none;border-radius:10px;background:${sideColor};color:#ffffff;font-size:13.5px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;touch-action:manipulation;">Unpack &#215;${bundle.count}</button>`}
                <button id="tv-mob-cluster-closeall" type="button" style="flex:1 1 0;min-height:44px;border:1px solid rgba(242,54,69,0.35);border-radius:10px;background:rgba(242,54,69,0.12);color:#f23645;font-size:13px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;touch-action:manipulation;">${mobCloseBtnText}</button>
            </div>
        `;

        hud.querySelectorAll('.tv-mob-cluster-seed').forEach((sb) => {
            sb.onclick = () => {
                const seedB = mobPosSeedMembers.length >= 2 && mobPosSeedMembers.length < (bundle.members || []).length
                    ? { ...bundle, role: 'pos', hasMixedRoles: false, count: mobPosSeedMembers.length, members: mobPosSeedMembers }
                    : bundle;
                triggerSeedClusterTarget(ui, seedB, sb.getAttribute('data-seed'));
            };
        });
        hud.querySelectorAll('.tv-mob-arm-free').forEach((ab) => {
            ab.onclick = () => {
                const role = ab.getAttribute('data-role') === 'sl' ? 'sl' : 'tp';
                const lots = Number(ab.getAttribute('data-lots') || 0);
                ui._armedQuickPlace = { role, lots, symbol: sym };
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                hideMobileOrderHud(ui);
                window.FyersAPI?.showToast?.(`Tap empty chart price to place Pool ${role.toUpperCase()} (${lots})`, 'info');
            };
        });

        hud.querySelectorAll('.tv-mob-cluster-tab').forEach((tb) => {
            tb.onclick = () => {
                ui._clusterSideFilter = tb.getAttribute('data-filter') || 'all';
                syncMobileClusterHud(ui, bundle, m);
            };
        });
        hud.querySelectorAll('.tv-mob-pnl-tab').forEach((ptb) => {
            ptb.onclick = () => {
                const k = ptb.getAttribute('data-pnl') || 'all';
                ui._clusterPnlFilter = ui._clusterPnlFilter === k ? 'all' : k;
                syncMobileClusterHud(ui, bundle, m);
            };
        });
        const mobSortBtn = hud.querySelector('#tv-mob-sort-btn');
        if (mobSortBtn) {
            mobSortBtn.onclick = () => {
                ui._clusterSortMode = ui._clusterSortMode === 'default' ? 'pnl_desc' : (ui._clusterSortMode === 'pnl_desc' ? 'pnl_asc' : 'default');
                syncMobileClusterHud(ui, bundle, m);
            };
        }

        const btnDismiss = hud.querySelector('#tv-mob-hud-dismiss');
        if (btnDismiss) {
            btnDismiss.onclick = () => {
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                ui._touchPinnedKind = null;
                ui._touchPinnedTicket = null;
                hideMobileOrderHud(ui);
            };
        }

        hud.querySelectorAll('.tv-mob-row-pooladd').forEach((addBtn) => {
            addBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const mem = _findBundleMember(bundle, addBtn.getAttribute('data-mkey'), addBtn.getAttribute('data-ticket'), addBtn.getAttribute('data-role'));
                const mt = mem && mem.data && mem.data.mergedTarget;
                if (!mt) return;
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                hideMobileOrderHud(ui);
                openInlinePoolAddConfirm(ui, mt, mem.adapter || (mt.role === 'sl' ? mem.data.slLine : mem.data.tpLine), mem.data);
            };
        });
        hud.querySelectorAll('.tv-mob-row-poolmanage').forEach((mgBtn) => {
            mgBtn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const mem = _findBundleMember(bundle, mgBtn.getAttribute('data-mkey'), mgBtn.getAttribute('data-ticket'), mgBtn.getAttribute('data-role'));
                const mt = mem && mem.data && mem.data.mergedTarget;
                if (!mt) return;
                const mKey = _getMemberKey(bundle, mem);
                saveClusterReturnSnapshot(ui, null, bundle, bundle.leaderAdapter || mem.adapter, null, mKey, true);
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                hideMobileOrderHud(ui);
                window.TVDraftOrderModes?.openHybridManageMergedTarget?.(ui, mt, null, {
                    explicit: true,
                    fromClusterKey: String(bundle.key),
                    returnLabel: (bundle.hasMixedRoles && bundle.roleCounts) ? (_formatClusterRoleTag(bundle, 'ORD') || `×${bundle.count}`) : `×${bundle.count}`
                });
            };
        });

        hud.querySelectorAll('.tv-mob-cluster-row').forEach((rowBtn) => {
            rowBtn.onclick = () => {
                const mem = _findBundleMember(bundle, rowBtn.getAttribute('data-mkey'), rowBtn.getAttribute('data-ticket'), rowBtn.getAttribute('data-role'));
                if (!mem) return;
                const mRole = _getMemberRole(bundle, mem);
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = true;
                ui._touchPinnedKind = mRole === 'tp' ? 'tp' : (mRole === 'sl' ? 'sl' : (mRole === 'dyn' ? 'dyn_sl' : 'main'));
                ui._touchPinnedTicket = mem.ticket;
                if (typeof ui._applyChartHoverState === 'function') {
                    ui._applyChartHoverState(mem.ticket, null, null, mem.adapter);
                }
                syncMobileOrderHud(ui);
            };
        });

        const btnUnpack = hud.querySelector('#tv-mob-cluster-unpack');
        if (btnUnpack) {
            btnUnpack.onclick = () => {
                ui._tvExpandedClusterKey = bundle.key;
                ui._mobileClusterKey = null;
                ui._touchHoverPinned = false;
                hideMobileOrderHud(ui);
                layoutOverlappingChartLines(ui);
                refreshOrderGroupHighlight(ui);
            };
        }

        const btnCloseAll = hud.querySelector('#tv-mob-cluster-closeall');
        if (btnCloseAll) {
            btnCloseAll.onclick = () => {
                const footer = hud.querySelector('#tv-mob-cluster-footer');
                if (!footer) return;
                footer._tvMobConfirmAt = Date.now();
                const execMobClose = (dir) => {
                    if ((Date.now() - Number(footer._tvMobConfirmAt || 0)) < 500) return;
                    const subB = subsetClusterBundle(bundle, dir, ui) || bundle;
                    hideMobileOrderHud(ui);
                    if (typeof ui._queueClusterActionConfirm === 'function') {
                        ui._queueClusterActionConfirm(subB, 0, subB.leaderAdapter);
                    } else {
                        _executePickerBatchCloseOrClear(ui, subB);
                    }
                };
                const mobPosRoleCnt = bundle.roleCounts ? Number(bundle.roleCounts.pos || 0) : 0;
                const mobExitRoleCnt = bundle.roleCounts ? Number((bundle.roleCounts.tp || 0) + (bundle.roleCounts.sl || 0) + (bundle.roleCounts.dyn || 0)) : 0;
                const hasMobSplitRoleMenu = Boolean(bundle.hasMixedRoles && mobPosRoleCnt > 0 && mobExitRoleCnt > 0);
                if (hasMobSplitRoleMenu && mobFilter === 'all') {
                    footer.innerHTML = `
                        <button id="tv-mob-cluster-keep" type="button" style="flex:0.7 1 0;min-height:44px;border:1px solid ${hairCol};border-radius:10px;background:transparent;color:${textCol};font-size:12px;font-weight:700;cursor:pointer;touch-action:manipulation;">Keep</button>
                        <button id="tv-mob-close-pos" type="button" style="flex:1 1 0;min-height:44px;border:none;border-radius:10px;background:#2962ff;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;touch-action:manipulation;">Pos (${bundle.buyLots > 0 ? '+' : '-'}${bundle.totalLots})</button>
                        <button id="tv-mob-close-exits" type="button" style="flex:1 1 0;min-height:44px;border:none;border-radius:10px;background:#f97316;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;touch-action:manipulation;">Exits (&#215;${mobExitRoleCnt})</button>
                        <button id="tv-mob-cluster-confirm" type="button" style="flex:0.9 1 0;min-height:44px;border:none;border-radius:10px;background:#f23645;color:#fff;font-size:11.5px;font-weight:800;cursor:pointer;touch-action:manipulation;">All &#215;${bundle.count}</button>
                    `;
                    const btnPosC = footer.querySelector('#tv-mob-close-pos');
                    if (btnPosC) btnPosC.onclick = () => execMobClose('pos');
                    const btnExC = footer.querySelector('#tv-mob-close-exits');
                    if (btnExC) btnExC.onclick = () => execMobClose('exits');
                } else if (bundle.isMixed && mobFilter === 'all') {
                    footer.innerHTML = `
                        <button id="tv-mob-cluster-keep" type="button" style="flex:0.8 1 0;min-height:44px;border:1px solid ${hairCol};border-radius:10px;background:transparent;color:${textCol};font-size:12px;font-weight:700;cursor:pointer;touch-action:manipulation;">Keep</button>
                        <button id="tv-mob-close-buy" type="button" style="flex:1 1 0;min-height:44px;border:none;border-radius:10px;background:#2962ff;color:#fff;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">Buy &#215;${bundle.buyCount}</button>
                        <button id="tv-mob-close-sell" type="button" style="flex:1 1 0;min-height:44px;border:none;border-radius:10px;background:#f23645;color:#fff;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">Sell &#215;${bundle.sellCount}</button>
                        <button id="tv-mob-cluster-confirm" type="button" style="flex:1 1 0;min-height:44px;border:none;border-radius:10px;background:#334155;color:#fff;font-size:12px;font-weight:800;cursor:pointer;touch-action:manipulation;">All &#215;${bundle.count}</button>
                    `;
                    const btnBuyC = footer.querySelector('#tv-mob-close-buy');
                    if (btnBuyC) btnBuyC.onclick = () => execMobClose('buy');
                    const btnSellC = footer.querySelector('#tv-mob-close-sell');
                    if (btnSellC) btnSellC.onclick = () => execMobClose('sell');
                } else {
                    footer.innerHTML = `
                        <button id="tv-mob-cluster-confirm" type="button" style="flex:1.4 1 0;min-height:44px;border:none;border-radius:10px;background:#f23645;color:#fff;font-size:13px;font-weight:800;cursor:pointer;touch-action:manipulation;">Confirm &#215;${mobActionBundle.count}</button>
                        <button id="tv-mob-cluster-keep" type="button" style="flex:1 1 0;min-height:44px;border:1px solid ${hairCol};border-radius:10px;background:transparent;color:${textCol};font-size:13px;font-weight:700;cursor:pointer;touch-action:manipulation;">Keep</button>
                    `;
                }
                const btnKeep = footer.querySelector('#tv-mob-cluster-keep');
                if (btnKeep) btnKeep.onclick = () => syncMobileClusterHud(ui, bundle, m);
                const btnConf = footer.querySelector('#tv-mob-cluster-confirm');
                if (btnConf) btnConf.onclick = () => execMobClose(mobFilter);
            };
        }
        return true;
    }

    function _isPillObscuredByNonChartScreen(docRef, topPx, rightPx, vw, estW, estH, ifRect = null) {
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
                const winRef = docRef.defaultView || window;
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

    function _bindUniversalPillOverlayWatchers(ui, docRef) {
        try {
            if (typeof MutationObserver !== 'function') return;
            const scheduleSync = (withBrackets = false) => {
                if (withBrackets) ui._uopSyncBrackets = true;
                if (ui._uopOverlayRaf) return;
                ui._uopOverlayRaf = requestAnimationFrame(() => {
                    const doBrackets = Boolean(ui._uopSyncBrackets);
                    ui._uopOverlayRaf = 0;
                    ui._uopSyncBrackets = false;
                    syncUniversalOrdersPill(ui, docRef);
                    if (doBrackets && typeof renderOrderGroupBrackets === 'function') {
                        renderOrderGroupBrackets(ui, docRef);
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
                    docRef.body._tvUopBodyObs = new MutationObserver(() => _bindUniversalPillOverlayWatchers(ui, docRef));
                    docRef.body._tvUopBodyObs.observe(docRef.body, {
                        childList: true,
                        subtree: false
                    });
                }
            }
        } catch (_) {}
    }

    function syncUniversalOrdersPill(ui, iframeDocOverride = null) {
        try {
            if (!ui) return;
            const bundle = _buildUniversalAllOrdersBundle(ui);
            let pill = document.getElementById('tv-universal-orders-pill');
            const cleanToolHide = Boolean(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode());
            if (!bundle || bundle.count < 2 || ui._pendingTargetConfirm || cleanToolHide) {
                if (pill) pill.style.display = 'none';
                return;
            }
            const docRef = iframeDocOverride || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
            _bindUniversalPillOverlayWatchers(ui, docRef);
            const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function')
                ? ui._getMainChartPaneCanvas(docRef)
                : (docRef ? docRef.querySelector('canvas') : null);
            const cvRect = cv0 && typeof cv0.getBoundingClientRect === 'function' ? cv0.getBoundingClientRect() : null;
            const iframeEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
            const ifRect = iframeEl && typeof iframeEl.getBoundingClientRect === 'function' ? iframeEl.getBoundingClientRect() : null;
            if (!cvRect || !ifRect || cvRect.width < 120 || cvRect.height < 80) {
                if (pill) pill.style.display = 'none';
                return;
            }
            const vw = window.innerWidth || 1280;
            const m = _getMobileViewportMetrics(ui);
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const bgCol = isDark ? 'rgba(30,34,45,0.95)' : 'rgba(255,255,255,0.96)';
            const textCol = isDark ? '#d1d4dc' : '#131722';
            const brdCol = bundle.isMixed ? '#475569' : (bundle.isBuy ? '#2962ff' : '#f23645');
            const cSymPill = (ui && typeof ui._getCurrencySymbol === 'function') ? ui._getCurrencySymbol() : '$';
            const pnlVal = Number(bundle.totalPnl || 0);
            const pnlStr = _formatConsolidatedPnl(pnlVal, cSymPill);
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
                        if (lr && lr.height > 0 && lr.height <= 92) {
                            legendBot = Math.max(legendBot, lr.bottom + 4);
                        }
                    }
                    const tradeHud = docRef && docRef.getElementById('tv-native-onchart-trade-widget');
                    if (tradeHud && typeof tradeHud.getBoundingClientRect === 'function') {
                        const cs = (docRef.defaultView || window).getComputedStyle(tradeHud);
                        const wr = tradeHud.getBoundingClientRect();
                        if (cs && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0.1 && wr && wr.height > 8) {
                            legendBot = Math.max(legendBot, wr.bottom + 4);
                        }
                    }
                    const qdBar = docRef && docRef.getElementById('tv-mob-quick-draft-bar');
                    if (qdBar && typeof qdBar.getBoundingClientRect === 'function') {
                        const qcs = (docRef.defaultView || window).getComputedStyle(qdBar);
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
            const hPx = bundle.isMixed ? (m.isMobileLayout ? 36 : 36) : (m.isMobileLayout ? 24 : 23);
            const checkW = Math.max(m.isMobileLayout ? 190 : 210, (pill && pill.offsetWidth) || 0);
            const checkH = Math.max(hPx, (pill && pill.offsetHeight) || 0);
            if (_isPillObscuredByNonChartScreen(docRef, topPx, rightPx, vw, checkW, checkH, ifRect)) {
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
            const buyPnlStr = _formatConsolidatedPnl(buyPnlVal, cSymPill);
            const sellPnlStr = _formatConsolidatedPnl(sellPnlVal, cSymPill);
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
            const pillRoleTag = bundle.hasMixedRoles && bundle.roleCounts
                ? _formatClusterRoleTag(bundle, 'ORD')
                : `&#215;${bundle.count}`;
            const bodySig = `${bundle.buyLots}:${bundle.sellLots}:${bundle.buyCount}:${bundle.sellCount}:${bundle.buyExec}:${bundle.sellExec}:${bundle.count}:${bundle.pendingCount}:${bundle.execCount}:${bundle.hasMixedRoles ? 1 : 0}:${bundle.roleCounts ? `${bundle.roleCounts.pos}:${bundle.roleCounts.tp}:${bundle.roleCounts.sl}:${bundle.roleCounts.dyn}` : ''}:${isDark ? 1 : 0}:${m.isMobileLayout ? 1 : 0}`;
            if (pill._tvBodySig !== bodySig) {
                pill._tvBodySig = bodySig;
                if (bundle.isMixed) {
                    const divCol = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.10)';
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
                    `;
                } else {
                    const singleBadge = `<span style="padding:0 7px;background:${brdCol};color:#fff;display:inline-flex;align-items:center;font-variant-numeric:tabular-nums;">${bundle.isBuy ? '+' : '-'}${bundle.totalLots}</span>`;
                    pill.innerHTML = `${singleBadge}<span style="display:inline-flex;align-items:center;gap:5px;padding:0 7px;white-space:nowrap;"><span style="color:${mutedNeutralCol};">${pillRoleTag}</span>${valHtml}${pendBadge}</span>`;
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
            pill._tvBundle = bundle;

            const openPickerFromPill = () => {
                const liveB = _buildUniversalAllOrdersBundle(ui);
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
                    syncMobileClusterHud(ui, liveB, _getMobileViewportMetrics(ui));
                    return;
                }
                ui._isPointerInClusterPicker = true;
                ui._clusterPickerLockPos = null;
                if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                const pRect = pill.getBoundingClientRect();
                renderDesktopClusterPicker(ui, liveB, liveB.leaderAdapter, docRef, null, {
                    left: pRect.left,
                    right: pRect.right,
                    top: pRect.top,
                    bottom: pRect.bottom,
                });
            };
            pill.onmouseenter = () => {
                if (_getMobileViewportMetrics(ui).isMobileLayout) return;
                openPickerFromPill();
            };
            pill.onmouseleave = (ev) => {
                const rel = ev && ev.relatedTarget;
                if (rel && rel.closest && rel.closest('#tv-cluster-picker')) return;
                ui._isPointerInClusterPicker = false;
                if (ui._clusterHoverExitTimer) clearTimeout(ui._clusterHoverExitTimer);
                ui._clusterHoverExitTimer = setTimeout(() => {
                    ui._clusterHoverExitTimer = null;
                    if (ui._isPointerInClusterPicker || shouldKeepHoverAlive(ui)) return;
                    hideDesktopClusterPicker(ui);
                }, 240);
            };
            pill.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                openPickerFromPill();
            };
        } catch (_) {}
    }

    function syncMobileOrderHud(ui) {
        try {
            if (!ui) return false;
            if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode()) {
                hideMobileOrderHud(ui);
                return false;
            }
            const m = _getMobileViewportMetrics(ui);
            const activeT = ui._hoveredOrderTicket ?? ui._touchPinnedTicket;
            const mobCluster = (activeT == null && ui._mobileClusterKey)
                ? (ui._mobileClusterKey === 'universal:all'
                    ? _buildUniversalAllOrdersBundle(ui)
                    : (ui._tvClusterByKey ? ui._tvClusterByKey.get(String(ui._mobileClusterKey)) : null))
                : null;
            if (!ui._touchHoverPinned || (activeT == null && !mobCluster) || ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated) || (!m.isMobileLayout && !m.isTouchMode)) {
                hideMobileOrderHud(ui);
                return false;
            }
            if (mobCluster && activeT == null) {
                return syncMobileClusterHud(ui, mobCluster, m);
            }
            const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
            const pair = entries.find(([t, d]) => d && !d.destroyed && String(t) === String(activeT));
            const data = pair && pair[1];
            if (!data || data.destroyed) {
                hideMobileOrderHud(ui);
                return false;
            }
            const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
            if (!posLike || posLike.isDraft || String(posLike.ticket) === '__DRAFT__') {
                hideMobileOrderHud(ui);
                return false;
            }
            ensureConfirmCardCss();
            _bindMobileVisualViewport(ui);

            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const isPoolMt = Boolean(data.isMergedTargetEntry && data.mergedTarget);
            const poolMt = isPoolMt ? data.mergedTarget : null;
            const isOrd = Boolean(!isPoolMt && data.isPendingOrderData && data.ord);
            const curKind = isPoolMt ? (poolMt.role === 'sl' ? 'sl' : 'tp') : (ui._touchPinnedKind || 'main');
            const isBuy = String(posLike.type || 'BUY').toUpperCase().includes('BUY');
            const sideColor = isPoolMt ? (poolMt.role === 'sl' ? '#f97316' : '#089981') : (isBuy ? '#2962ff' : '#f23645');
            const accent = curKind === 'tp' ? '#089981' : (curKind === 'sl' ? '#f97316' : (curKind === 'dyn_sl' ? '#8b5cf6' : sideColor));
            const bgCol = isDark ? 'rgba(26,30,40,0.97)' : 'rgba(255,255,255,0.98)';
            const textCol = isDark ? '#e2e8f0' : '#131722';
            const mutedCol = isDark ? '#8b92a5' : '#64748b';
            const hairCol = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)';

            const sym = posLike.symbol || ui.currentSymbol;
            const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2;
            const rawT = String(posLike.ticket || '');
            const shortT = rawT.length > 4 ? rawT.slice(-4) : rawT;
            const lotsVal = Number(posLike.lots || 0);
            const signedLots = isPoolMt ? String(lotsVal) : (isBuy ? `+${lotsVal}` : `-${lotsVal}`);
            const sideLabel = isPoolMt ? `POOL ${poolMt.role === 'sl' ? 'SL' : 'TP'}` : (isOrd ? String(data.ord.type || 'LIMIT').toUpperCase().replace('_', ' ') : (isBuy ? 'BUY' : 'SELL'));
            const entryPx = Number(posLike.open_price || 0);

            const tpPx = isPoolMt ? (poolMt.role !== 'sl' ? Number(poolMt.price || 0) : 0) : (ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(posLike, 'tp') : 0);
            const slPx = isPoolMt ? (poolMt.role === 'sl' ? Number(poolMt.price || 0) : 0) : (ui._getEffectiveTargetPrice ? ui._getEffectiveTargetPrice(posLike, 'sl') : 0);
            const dynRule = isPoolMt ? null : (ui._getDynamicSlRuleForPos ? ui._getDynamicSlRuleForPos(posLike) : null);
            const dynPx = isPoolMt ? Number(poolMt.dynSl?.trigger_price || 0) : (dynRule && Number(dynRule.trigger_price) > 0 ? Number(dynRule.trigger_price) : 0);

            let metricPx = entryPx;
            let metricLbl = isOrd ? 'Entry' : 'Open';
            if (curKind === 'tp' && tpPx > 0) { metricPx = tpPx; metricLbl = 'TP'; }
            else if (curKind === 'sl' && slPx > 0) { metricPx = slPx; metricLbl = 'SL'; }
            else if (curKind === 'dyn_sl' && dynPx > 0) { metricPx = dynPx; metricLbl = '⚡ Trig'; }

            let pnlProjHtml = '';
            try {
                if (typeof ui._computeAccountProjectionAtPrice === 'function') {
                    const projAtPx = (curKind === 'tp' || curKind === 'sl' || curKind === 'dyn_sl') && metricPx > 0 ? metricPx : 0;
                    const pr = ui._computeAccountProjectionAtPrice(posLike, projAtPx);
                    if (pr) {
                        const pnlVal = projAtPx > 0 ? pr.totalPnl : pr.nowTotalPnl;
                        const balVal = projAtPx > 0 ? pr.projBal : pr.nowBal;
                        const pnlCol = pnlVal >= 0 ? '#089981' : '#f23645';
                        const pct = pr.balance > 0 ? (pnlVal / pr.balance) * 100 : 0;
                        const pnlTxt = `${pnlVal >= 0 ? '+' : '-'}${ui._formatMoneyPlain ? ui._formatMoneyPlain(Math.abs(pnlVal), pr.currencySym) : Math.abs(pnlVal).toFixed(2)}`;
                        pnlProjHtml = `<span style="color:${pnlCol};font-weight:800;font-variant-numeric:tabular-nums;">${pnlTxt}</span><span style="color:${mutedCol};font-size:11px;font-variant-numeric:tabular-nums;">Eq ${ui._formatMoneyPlain ? ui._formatMoneyPlain(balVal, pr.currencySym) : balVal.toFixed(0)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)</span>`;
                    }
                }
            } catch (_) {}

            const chipBtnStyle = (c) => `height:32px;padding:0 10px;border-radius:8px;border:1px solid ${c}44;background:${c}18;color:${c};font-size:11.5px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:4px;touch-action:manipulation;white-space:nowrap;`;
            const targetChips = [];
            if (isPoolMt) {
                const pSumMob = window.TradingEngine?.getExitPoolSummary?.(poolMt.symbol || sym);
                const freeMob = pSumMob && pSumMob[curKind] ? Math.max(0, Math.round(Number(pSumMob[curKind].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
                if (freeMob > 1e-6) {
                    const fStrMob = Number.isInteger(freeMob) ? String(freeMob) : String(Number(freeMob.toFixed(4)));
                    targetChips.push(`<button type="button" data-mob-pooladd="${poolMt.id}" style="${chipBtnStyle('#7c3aed')}">+ Add (+${fStrMob})</button>`);
                }
                targetChips.push(`<button type="button" data-mob-poolmanage="${poolMt.id}" style="${chipBtnStyle(sideColor)}">Manage / Pin / Split</button>`);
            } else {
                if (tpPx > 0) targetChips.push(`<button type="button" data-mob-jump="tp" style="${chipBtnStyle('#089981')}">TP ${tpPx.toFixed(dec)}</button>`);
                else targetChips.push(`<button type="button" data-mob-seed="tp" style="${chipBtnStyle('#089981')}">+ TP</button>`);
                if (slPx > 0) targetChips.push(`<button type="button" data-mob-jump="sl" style="${chipBtnStyle('#f97316')}">SL ${slPx.toFixed(dec)}</button>`);
                else targetChips.push(`<button type="button" data-mob-seed="sl" style="${chipBtnStyle('#f97316')}">+ SL</button>`);
                if (dynPx > 0) targetChips.push(`<button type="button" data-mob-jump="dyn_sl" style="${chipBtnStyle('#8b5cf6')}">⚡ ${dynPx.toFixed(dec)}</button>`);
                if (window.TradingEngine?.isHybridMode?.(sym) && (curKind === 'tp' || curKind === 'sl') && (!isOrd || (data.ord && data.ord.reduceOnly && (data.ord.netExitRole === 'tp' || data.ord.netExitRole === 'sl')))) {
                    targetChips.push(`<button type="button" data-mob-topool="${curKind}" style="${chipBtnStyle('#7c3aed')}">To Pool</button>`);
                }
            }
            const chipsRowHtml = targetChips.length
                ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:0 12px 8px;">${targetChips.join('')}</div>`
                : '';

            const editTitle = isPoolMt ? `Edit Pool ${curKind.toUpperCase()}` : (curKind === 'tp' ? 'Edit TP' : (curKind === 'sl' ? 'Edit SL' : (curKind === 'dyn_sl' ? 'Edit ⚡ Dyn SL' : (isOrd ? 'Edit Order' : 'Edit TP / SL'))));
            const closeTitle = isPoolMt ? 'Delete Pool' : (curKind === 'tp' ? 'Remove TP' : (curKind === 'sl' ? 'Remove SL' : (curKind === 'dyn_sl' ? 'Remove Dyn SL' : (isOrd ? 'Cancel Order' : 'Close'))));
            const cardW = Math.max(260, Math.min(m.vw - 12, 440));

            let hud = document.getElementById('tv-mobile-order-hud');
            if (!hud) {
                hud = document.createElement('div');
                hud.id = 'tv-mobile-order-hud';
                hud.setAttribute('role', 'region');
                hud.setAttribute('aria-label', 'Selected order controls');
                document.body.appendChild(hud);
            }
            hud.style.cssText = `
                position: fixed;
                left: 50%;
                transform: translateX(-50%);
                bottom: calc(${m.bottomOffset}px + env(safe-area-inset-bottom, 0px));
                width: ${cardW}px;
                max-width: calc(100vw - 12px);
                z-index: 10045;
                display: block;
                background: ${bgCol};
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                border: 1px solid ${accent}66;
                border-top: 2.5px solid ${accent};
                border-radius: 14px;
                box-shadow: ${isDark ? '0 10px 28px rgba(0,0,0,0.52)' : '0 8px 24px rgba(15,23,42,0.16)'};
                color: ${textCol};
                font-family: -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif;
                overflow: hidden;
                box-sizing: border-box;
                -webkit-tap-highlight-color: transparent;
            `;
            const _ouiHud = window.TVOrderUI;
            const _hudEditIco = (_ouiHud && _ouiHud.ICONS && _ouiHud.ICONS.edit) || '&#9998;';
            const _hudRevIco = (_ouiHud && _ouiHud.ICONS && _ouiHud.ICONS.reverse) || '&#8644;';
            const _hudTrashIco = (_ouiHud && _ouiHud.ICONS && _ouiHud.ICONS.trash) || '';
            const _hudCloseIco = (_ouiHud && _ouiHud.ICONS && _ouiHud.ICONS.close) || '&#10005;';
            hud.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 8px 12px;">
                    <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <span style="padding:2px 7px;border-radius:6px;background:${sideColor};color:#fff;font-size:11px;font-weight:800;letter-spacing:0.2px;">${sideLabel} ${signedLots}</span>
                            <span style="font-size:12px;font-weight:800;font-variant-numeric:tabular-nums;">#${shortT}</span>
                            <span style="color:${mutedCol};font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;">${metricLbl} ${metricPx > 0 ? metricPx.toFixed(dec) : ''}</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;">
                            ${pnlProjHtml || `<span style="color:${mutedCol};font-size:11px;">Hold line to drag · Tap below to edit</span>`}
                        </div>
                    </div>
                    <button id="tv-mob-hud-dismiss" type="button" aria-label="Dismiss order summary" style="width:40px;height:40px;flex-shrink:0;border:none;border-radius:10px;background:${isDark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)'};color:${mutedCol};font-size:16px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;touch-action:manipulation;">${_hudCloseIco}</button>
                </div>
                ${chipsRowHtml}
                <div style="display:flex;align-items:center;gap:8px;padding:8px 10px 10px;border-top:1px solid ${hairCol};">
                    <button id="tv-mob-hud-edit" type="button" style="flex:1.2 1 0;min-height:44px;border:none;border-radius:10px;background:${accent};color:#ffffff;font-size:13px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;touch-action:manipulation;">${_hudEditIco}<span>${editTitle}</span></button>
                    ${(isPoolMt || (window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(ui?.currentSymbol))) ? '' : `<button id="tv-mob-hud-reverse" type="button" style="flex:0.9 1 0;min-height:44px;border:1px solid ${accent}44;border-radius:10px;background:${accent}14;color:${accent};font-size:12.5px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;touch-action:manipulation;">${_hudRevIco}<span>Reverse</span></button>`}
                    <button id="tv-mob-hud-close" type="button" style="flex:0.95 1 0;min-height:44px;border:1px solid rgba(242,54,69,0.35);border-radius:10px;background:rgba(242,54,69,0.12);color:#f23645;font-size:12.5px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;touch-action:manipulation;">${_hudTrashIco}<span>${closeTitle}</span></button>
                </div>
            `;

            const openKind = (k) => {
                hideMobileOrderHud(ui);
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            hideMobileOrderHud(ui);
                const mapAd = k === 'tp' ? data.tpLine : (k === 'sl' ? data.slLine : (k === 'dyn_sl' ? data.dynSlLine : (data.posLine || data.line)));
                if (data.pos) {
                    if (k === 'tp' || k === 'sl' || k === 'dyn_sl') ui._openTargetPriceEditor(data, data.pos, k, mapAd);
                    else ui._openProtectionModalSafe(data.pos, data, data.posLine);
                } else if (data.ord) {
                    if (k === 'tp' || k === 'sl' || k === 'dyn_sl') ui._openPendingTargetPriceEditor(data, data.ord, k, mapAd);
                    else ui.openPendingOrderInlineEditor(data.ord, data, data.line, { force: true });
                }
            };

            const btnDismiss = hud.querySelector('#tv-mob-hud-dismiss');
            if (btnDismiss) {
                btnDismiss.onclick = () => {
                    ui._touchHoverPinned = false;
                    ui._touchPinnedKind = null;
                    ui._hoveredLineTarget = null;
                    hideMobileOrderHud(ui);
                    if (typeof ui._applyChartHoverState === 'function') ui._applyChartHoverState(null, null, null, null);
                };
            }
            const btnEdit = hud.querySelector('#tv-mob-hud-edit');
            if (btnEdit) btnEdit.onclick = () => openKind(curKind);
            const btnRevMob = hud.querySelector('#tv-mob-hud-reverse');
            if (btnRevMob) {
                btnRevMob.onclick = () => {
                    hideMobileOrderHud(ui);
                    openReverseFlow(ui, activeT);
                };
            }
            const btnClose = hud.querySelector('#tv-mob-hud-close');
            if (btnClose) {
                btnClose.onclick = () => {
                    hideMobileOrderHud(ui);
                    if (isPoolMt && window.TVDraftOrderModes?.openMergedTargetEditor) {
                        const tLine = poolMt.role === 'sl' ? data.slLine : data.tpLine;
                        window.TVDraftOrderModes.openMergedTargetEditor(ui, data, tLine, { isDelete: true });
                    } else if (curKind === 'dyn_sl' && data.dynSlLine && typeof ui._queueDynSlConfirm === 'function') {
                        ui._queueDynSlConfirm(data, posLike, 0, data.dynSlLine);
                    } else if ((curKind === 'tp' || curKind === 'sl') && typeof ui._queueTargetConfirm === 'function') {
                        const tLine = curKind === 'tp' ? data.tpLine : data.slLine;
                        ui._queueTargetConfirm(data, posLike, curKind === 'tp' ? { tp: 0 } : { sl: 0 }, tLine);
                    } else if (isOrd && typeof ui._queueCancelOrderConfirm === 'function') {
                        ui._queueCancelOrderConfirm(data, data.ord, data.line);
                    } else if (data.pos && typeof ui._queueClosePositionConfirm === 'function') {
                        ui._queueClosePositionConfirm(data, data.pos, data.posLine);
                    }
                };
            }
            hud.querySelectorAll('[data-mob-jump]').forEach((chip) => {
                chip.onclick = () => openKind(chip.getAttribute('data-mob-jump'));
            });
            hud.querySelectorAll('[data-mob-seed]').forEach((chip) => {
                chip.onclick = () => triggerSeedPendingTarget(ui, activeT, chip.getAttribute('data-mob-seed'));
            });
            hud.querySelectorAll('[data-mob-pooladd]').forEach((chip) => {
                chip.onclick = () => {
                    hideMobileOrderHud(ui);
                    if (poolMt) openInlinePoolAddConfirm(ui, poolMt, poolMt.role === 'sl' ? data.slLine : data.tpLine, data);
                };
            });
            hud.querySelectorAll('[data-mob-poolmanage]').forEach((chip) => {
                chip.onclick = () => {
                    hideMobileOrderHud(ui);
                    if (poolMt) window.TVDraftOrderModes?.openHybridManageMergedTarget?.(ui, poolMt, null);
                };
            });
            hud.querySelectorAll('[data-mob-topool]').forEach((chip) => {
                chip.onclick = async () => {
                    const roleToPool = chip.getAttribute('data-mob-topool') || 'sl';
                    hideMobileOrderHud(ui);
                    const isSplitOrd = Boolean(isOrd && data.ord && data.ord.reduceOnly);
                    const res = await window.TradingEngine?.convertToPoolExit?.({
                        symbol: sym,
                        role: isSplitOrd ? (data.ord.netExitRole || roleToPool) : roleToPool,
                        ticket: isSplitOrd ? null : posLike.ticket,
                        orderTicket: isSplitOrd ? data.ord.ticket : null,
                        accountId: posLike.account_id || null
                    });
                    if (res && res.success === false) {
                        window.FyersAPI?.showToast?.(res.error || 'Could not convert to Pool Exit', 'error');
                    } else {
                        ui?.syncNativeChartLines?.();
                        requestAnimationFrame?.(() => redrawVisibleOrderLines());
                    }
                };
            });
            ui._mobHudTicket = activeT;
            return true;
        } catch (_) {
            return false;
        }
    }

    function positionCompactConfirmBar(ui, bar, actionsEl, coords, hasActions) {
        try {
            if (!bar) return false;
            ensureConfirmCardCss();
            _bindMobileVisualViewport(ui);
            const prevStyle = document.getElementById('tv-confirm-mobile-styles');
            const cssVersion = 'mobcard5';
            if ((!prevStyle || prevStyle.dataset.v !== cssVersion) && document.head) {
                const st = prevStyle || document.createElement('style');
                st.id = 'tv-confirm-mobile-styles';
                st.dataset.v = cssVersion;
                st.textContent = `
                    #tv-target-confirm-bar.tv-confirm-compact {
                        --tv-mob-surf: #ffffff;
                        --tv-mob-field: #f5f7fb;
                        --tv-mob-seg: #edf0f6;
                        --tv-mob-hair: rgba(15, 23, 42, 0.08);
                        --tv-mob-fg: #0f172a;
                        --tv-mob-muted: #64748b;
                        background: var(--tv-mob-surf) !important;
                        color: var(--tv-mob-fg) !important;
                        flex-wrap: wrap !important;
                        white-space: normal !important;
                        height: auto !important;
                        min-height: 44px !important;
                        max-height: calc(100vh - 130px) !important;
                        padding: 12px 14px 12px !important;
                        gap: 8px 8px !important;
                        overflow-y: auto !important;
                        overflow-x: hidden !important;
                        align-content: flex-start !important;
                        align-items: center !important;
                        overscroll-behavior: contain;
                        -webkit-overflow-scrolling: touch;
                        -webkit-tap-highlight-color: transparent;
                        transition: opacity 0.14s ease !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact[data-theme="dark"],
                    #tv-target-confirm-actions.tv-confirm-compact[data-theme="dark"] {
                        --tv-mob-surf: #181c27;
                        --tv-mob-field: rgba(255, 255, 255, 0.06);
                        --tv-mob-seg: rgba(255, 255, 255, 0.08);
                        --tv-mob-hair: rgba(255, 255, 255, 0.09);
                        --tv-mob-fg: #f1f5f9;
                        --tv-mob-muted: #94a3b8;
                        background: var(--tv-mob-surf) !important;
                        color: var(--tv-mob-fg) !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact {
                        --tv-mob-surf: #ffffff;
                        --tv-mob-seg: #edf0f6;
                        --tv-mob-hair: rgba(15, 23, 42, 0.08);
                        --tv-mob-fg: #0f172a;
                        background: var(--tv-mob-surf) !important;
                        color: var(--tv-mob-fg) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact.tv-mob-collapsed {
                        padding: 10px 14px !important;
                        min-height: 40px !important;
                        overflow: hidden !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact.tv-mob-collapsed > :not(.tv-mob-sheet-tools) {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact.tv-mob-dragging,
                    #tv-target-confirm-actions.tv-confirm-compact.tv-mob-dragging {
                        opacity: 0.14 !important;
                        pointer-events: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact[data-mob-title]::before {
                        content: attr(data-mob-title);
                        flex: 1 1 100%;
                        display: block;
                        font-size: 13px;
                        font-weight: 700;
                        letter-spacing: -0.1px;
                        padding: 2px 84px 8px 2px;
                        margin-bottom: 2px;
                        border-bottom: 1px solid var(--tv-mob-hair);
                        color: var(--tv-mob-fg);
                    }
                    #tv-target-confirm-bar.tv-confirm-compact.tv-mob-collapsed[data-mob-title]::before {
                        padding-bottom: 0;
                        margin-bottom: 0;
                        border-bottom: none;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-mob-sheet-tools {
                        position: absolute !important;
                        top: 9px !important;
                        right: 12px !important;
                        display: inline-flex !important;
                        align-items: center !important;
                        gap: 6px !important;
                        z-index: 2 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-mob-sheet-tools button {
                        position: relative !important;
                        height: 30px !important;
                        min-height: 30px !important;
                        min-width: 30px !important;
                        padding: 0 9px !important;
                        font-size: 12px !important;
                        font-weight: 700 !important;
                        border: none !important;
                        border-radius: 9px !important;
                        background: var(--tv-mob-seg) !important;
                        color: var(--tv-mob-fg) !important;
                        display: inline-flex !important;
                        align-items: center !important;
                        justify-content: center !important;
                        touch-action: manipulation;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-mob-sheet-tools button::after {
                        content: "";
                        position: absolute;
                        inset: -7px;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-slot-hide-tag {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-draft-mode-wrap {
                        flex: 1 1 auto !important;
                        height: 40px !important;
                        padding: 3px !important;
                        gap: 3px !important;
                        border: none !important;
                        border-radius: 12px !important;
                        background: var(--tv-mob-seg) !important;
                        display: inline-flex !important;
                        align-items: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-draft-mode-wrap > button {
                        flex: 1 1 0 !important;
                        height: 34px !important;
                        min-height: 34px !important;
                        padding: 0 8px !important;
                        border-radius: 9px !important;
                        font-size: 12px !important;
                        font-weight: 600 !important;
                        justify-content: center !important;
                        border: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-draft-exec-badge {
                        height: 40px !important;
                        min-height: 40px !important;
                        padding: 0 11px !important;
                        border-radius: 11px !important;
                        font-size: 10.5px !important;
                        font-weight: 700 !important;
                        letter-spacing: 0.4px !important;
                        border: 1px solid var(--tv-mob-hair) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-draft-flip,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-inline-dyn,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-prot-inline-dyn {
                        flex: 1 1 110px !important;
                        height: 42px !important;
                        min-height: 42px !important;
                        border-radius: 11px !important;
                        font-size: 13px !important;
                        font-weight: 700 !important;
                        justify-content: center !important;
                        border: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact input {
                        height: 44px !important;
                        min-height: 44px !important;
                        font-size: 16px !important;
                        font-weight: 700 !important;
                        font-variant-numeric: tabular-nums !important;
                        min-width: 72px !important;
                        max-width: 100% !important;
                        padding: 0 12px !important;
                        border-radius: 12px !important;
                        border: none !important;
                        color: var(--tv-mob-fg) !important;
                        flex: 1 1 115px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-target-rr-input {
                        flex: 0 1 84px !important;
                        min-width: 68px !important;
                        background: var(--tv-mob-field) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact select {
                        height: 44px !important;
                        min-height: 44px !important;
                        font-size: 13.5px !important;
                        font-weight: 600 !important;
                        max-width: 100% !important;
                        padding: 0 10px !important;
                        border-radius: 12px !important;
                        background: var(--tv-mob-field) !important;
                        border: none !important;
                        color: var(--tv-mob-fg) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact button {
                        height: 42px !important;
                        min-height: 42px !important;
                        font-size: 13px !important;
                        font-weight: 700 !important;
                        padding: 0 12px !important;
                        border-radius: 11px !important;
                        touch-action: manipulation;
                        transition: background 0.14s ease, transform 0.08s ease;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-group {
                        height: 46px !important;
                        border-radius: 12px !important;
                        border: 1px solid var(--tv-mob-hair) !important;
                        background: var(--tv-mob-field) !important;
                        overflow: hidden !important;
                        flex: 1 1 100% !important;
                        width: 100% !important;
                        display: inline-flex !important;
                        align-items: stretch !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-group > :not(:first-child) {
                        border-left: 1px solid var(--tv-mob-hair) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-group input {
                        height: 100% !important;
                        min-height: 0 !important;
                        flex: 1 1 90px !important;
                        width: auto !important;
                        border-radius: 0 !important;
                        background: transparent !important;
                        padding: 0 12px !important;
                        font-size: 16px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-group button,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-group select {
                        height: 100% !important;
                        min-height: 0 !important;
                        border-radius: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-tp > button:first-child,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-sl > button:first-child,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-sl > span:first-child,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-px > span:first-child {
                        min-width: 56px !important;
                        justify-content: center !important;
                        display: inline-flex !important;
                        align-items: center !important;
                        font-size: 12px !important;
                        font-weight: 700 !important;
                        background: transparent !important;
                        padding: 0 10px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-stealth {
                        min-width: 54px !important;
                        padding: 0 12px !important;
                        justify-content: center !important;
                        font-size: 12px !important;
                        background: transparent !important;
                        color: var(--tv-mob-muted) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-stealth.is-on {
                        background: rgba(8, 153, 129, 0.14) !important;
                        color: #089981 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-leg button,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-dyn-cfg > select,
                    #tv-target-confirm-bar.tv-confirm-compact .tv-seg-dyn-cfg > button {
                        flex: 1 1 0 !important;
                        min-width: 0 !important;
                        max-width: none !important;
                        width: auto !important;
                        justify-content: center !important;
                        text-align: center !important;
                        font-size: 13px !important;
                        background: transparent !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-inline-qty-group {
                        flex: 1 1 100% !important;
                        height: 46px !important;
                        gap: 8px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-inline-qty-group > span:last-child {
                        flex: 1 1 auto !important;
                        height: 46px !important;
                        border-radius: 12px !important;
                        border: 1px solid var(--tv-mob-hair) !important;
                        background: var(--tv-mob-field) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-inline-qty-group button {
                        width: 46px !important;
                        height: 100% !important;
                        min-height: 0 !important;
                        border-radius: 0 !important;
                        border-color: var(--tv-mob-hair) !important;
                        color: var(--tv-mob-fg) !important;
                        font-size: 17px !important;
                        font-weight: 700 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pend-inline-lots {
                        flex: 1 1 auto !important;
                        width: auto !important;
                        height: 100% !important;
                        min-height: 0 !important;
                        font-size: 16px !important;
                        font-weight: 700 !important;
                        color: var(--tv-mob-fg) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact button:active,
                    #tv-target-confirm-actions.tv-confirm-compact button:active {
                        transform: scale(0.97) !important;
                        opacity: 0.92;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact {
                        min-height: 60px !important;
                        height: auto !important;
                        padding: 10px 14px 12px !important;
                        gap: 10px !important;
                        justify-content: space-between !important;
                        align-items: center !important;
                        flex-wrap: wrap !important;
                        overflow: hidden !important;
                        -webkit-tap-highlight-color: transparent;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact[data-mob-solo="1"]::before {
                        content: attr(data-mob-title);
                        flex: 1 1 100%;
                        display: block;
                        font-size: 13px;
                        font-weight: 700;
                        padding: 2px 2px 8px;
                        border-bottom: 1px solid var(--tv-mob-hair);
                        color: var(--tv-mob-fg);
                    }
                    #tv-target-confirm-actions.tv-confirm-compact button {
                        height: 46px !important;
                        min-height: 46px !important;
                        border-radius: 12px !important;
                        border: none !important;
                        font-size: 14px !important;
                        font-weight: 700 !important;
                        padding: 0 16px !important;
                        gap: 6px !important;
                        touch-action: manipulation;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact #tv-target-confirm-apply {
                        flex: 1.4 1 120px !important;
                        background: var(--tv-apply-hover-bg, #2962ff) !important;
                        color: #ffffff !important;
                        box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14) !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact.tv-confirm-card-ui #tv-target-confirm-apply {
                        background: #f23645 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact #tv-target-confirm-cancel,
                    #tv-target-confirm-actions.tv-confirm-compact .tv-mob-keep-btn {
                        flex: 0.85 1 82px !important;
                        background: var(--tv-mob-seg) !important;
                        color: var(--tv-mob-fg) !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact #tv-target-confirm-edit,
                    #tv-target-confirm-actions.tv-confirm-compact #tv-target-confirm-reject-unlink,
                    #tv-target-confirm-actions.tv-confirm-compact #tv-remove-both-sl-btn,
                    #tv-target-confirm-actions.tv-confirm-compact #tv-target-confirm-close-last-close {
                        flex: 1 1 96px !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-compact button[data-mob-lbl]:not([data-mob-lbl=""])::after {
                        content: attr(data-mob-lbl);
                    }
                `;
                if (!prevStyle) document.head.appendChild(st);
            }

            const hasBar = Boolean(bar && bar.style.display !== 'none');
            const m = _getMobileViewportMetrics(ui);
            const vw = m.vw;
            bar.classList.remove('tv-confirm-compact');
            bar.classList.remove('tv-confirm-in-card');
            bar.classList.remove('tv-mob-collapsed');
            bar.classList.remove('tv-mob-dragging');
            bar.removeAttribute('data-mob-title');
            if (actionsEl) {
                actionsEl.classList.remove('tv-confirm-compact');
                actionsEl.classList.remove('tv-confirm-in-card');
                actionsEl.classList.remove('tv-mob-dragging');
                actionsEl.removeAttribute('data-mob-solo');
                actionsEl.removeAttribute('data-mob-title');
                const strayKeep = actionsEl.querySelector('.tv-mob-keep-btn');
                if (strayKeep) strayKeep.remove();
            }
            bar.style.width = '';
            if (actionsEl) actionsEl.style.width = '';

            const rawBarRect = (hasBar && typeof bar.getBoundingClientRect === 'function') ? bar.getBoundingClientRect() : null;
            const rawBarW = hasBar
                ? Math.max((rawBarRect && rawBarRect.width > 0) ? rawBarRect.width : 170, bar.scrollWidth || 0)
                : 0;
            const rawActRect = (hasActions && typeof actionsEl.getBoundingClientRect === 'function') ? actionsEl.getBoundingClientRect() : null;
            const rawActW = hasActions
                ? Math.max((rawActRect && rawActRect.width > 0) ? rawActRect.width : 60, (actionsEl && actionsEl.scrollWidth) || 0)
                : 0;
            const hasDesktopSlot = vw > 680
                && Boolean(ui && ui._pendingTargetConfirm && Number(ui._pendingTargetConfirm._shiftRightPx || 0) > 0)
                && Boolean(coords && Number.isFinite(coords.slotLeft) && Number.isFinite(coords.slotRight));
            if (hasDesktopSlot || !(vw <= 680 || (rawBarW + rawActW + 20 > vw))) {
                const strayTools = bar.querySelector('.tv-mob-sheet-tools');
                if (strayTools) strayTools.remove();
                return false;
            }

            hideMobileOrderHud(ui);
            const isDarkPos = Boolean(ui && ui.getTheme && ui.getTheme().isDark);
            const hairC = isDarkPos ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.10)';
            const dockBg = (bar.dataset && bar.dataset.bgColor) || (isDarkPos ? '#1e222d' : '#ffffff');
            const borderC = (bar.dataset && (bar.dataset.outerBorderColor || bar.dataset.borderColor)) || '#d1d4dc';
            const actBorderC = (actionsEl && actionsEl.dataset && actionsEl.dataset.borderColor) ? actionsEl.dataset.borderColor : borderC;
            const cardW = Math.max(260, Math.min(vw - 12, vw <= 680 ? 440 : 520));
            const sheetShadow = isDarkPos ? '0 10px 30px rgba(0,0,0,0.55)' : '0 8px 26px rgba(15,23,42,0.16)';

            const pend = ui && ui._pendingTargetConfirm;
            const rawT = pend && pend.ticket != null ? String(pend.ticket) : '';
            const shortT = rawT === '__DRAFT__' ? 'DRAFT' : (rawT.length > 4 ? `#${rawT.slice(-4)}` : (rawT ? `#${rawT}` : ''));
            let mobTitle = shortT || 'Order';
            if (pend) {
                const aT = pend.actionType;
                if (aT === 'close_position') mobTitle = `Close Position ${shortT}`;
                else if (aT === 'pending_batch_move') mobTitle = `Move ${pend.members ? `×${pend.members.length}` : ''} Pending`;
                else if (aT === 'pending_market_exec') mobTitle = `Execute Pending @ Mkt`;
                else if (aT === 'reverse_order') mobTitle = `Reverse ${shortT}`;
                else if (aT === 'cancel_order') mobTitle = `Cancel Order ${shortT}`;
                else if (aT === 'edit_both') mobTitle = `Edit TP / SL · ${shortT}`;
                else if (aT === 'edit_pending_order') mobTitle = rawT === '__DRAFT__' ? 'Place Draft Order' : `Edit Order ${shortT}`;
                else if (aT === 'modify_dyn_sl' || pend.slMode === 'dyn') mobTitle = pend.nextPrice === 0 ? `Remove Dyn SL · ${shortT}` : `⚡ Dynamic SL · ${shortT}`;
                else mobTitle = pend.nextPrice === 0 ? `Remove ${pend.isTpEdit ? 'TP' : 'SL'} · ${shortT}` : `${pend.mode === 'confirm' ? 'Confirm' : 'Edit'} ${pend.isTpEdit ? 'TP' : 'SL'} · ${shortT}`;
            }

            if (hasActions && !hasBar && !actionsEl.querySelector('#tv-target-confirm-cancel') && !(pend && pend.status === 'error')) {
                const keepBtn = document.createElement('button');
                keepBtn.type = 'button';
                keepBtn.className = 'tv-mob-keep-btn';
                keepBtn.textContent = 'Keep';
                keepBtn.style.color = isDarkPos ? '#cbd5e1' : '#334155';
                keepBtn.onclick = () => { if (ui && typeof ui._dismissTargetConfirmBar === 'function') ui._dismissTargetConfirmBar({ revert: false }); };
                actionsEl.insertBefore(keepBtn, actionsEl.firstChild);
            }

            if (hasActions && actionsEl) {
                const bCancel = actionsEl.querySelector('#tv-target-confirm-cancel');
                if (bCancel && !bCancel.textContent.trim()) bCancel.dataset.mobLbl = (pend && pend.mode === 'confirm') ? 'Undo' : 'Cancel';
                const bEdit = actionsEl.querySelector('#tv-target-confirm-edit');
                if (bEdit && !bEdit.textContent.trim()) bEdit.dataset.mobLbl = 'Edit';
                const bApply = actionsEl.querySelector('#tv-target-confirm-apply');
                if (bApply) {
                    if (!bApply.textContent.trim() && pend) {
                        const aT = pend.actionType;
                        bApply.dataset.mobLbl = aT === 'close_position' ? 'Close Mkt'
                            : (aT === 'cancel_order' ? 'Cancel Ord'
                            : ((aT === 'edit_both' || aT === 'edit_pending_order') ? 'Save'
                            : (pend.nextPrice === 0 ? 'Remove'
                            : ((aT === 'modify_dyn_sl' || pend.slMode === 'dyn') ? 'Arm Dyn' : 'Apply'))));
                    } else {
                        bApply.dataset.mobLbl = '';
                    }
                }
            }

            const isCollapsedMob = Boolean(ui && ui._mobSheetCollapsed && hasBar);
            const isDragGhost = Boolean(ui && (ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)));

            if (hasBar) {
                const pxSummary = (pend && Number(pend.nextPrice) > 0) ? ` · ${Number(pend.nextPrice).toFixed(pend.decimals || 2)}` : '';
                bar.classList.add('tv-confirm-compact');
                if (isCollapsedMob) {
                    bar.classList.add('tv-mob-collapsed');
                    bar.setAttribute('data-mob-title', `${mobTitle}${pxSummary}`);
                } else {
                    bar.setAttribute('data-mob-title', mobTitle);
                }
                if (isDragGhost) bar.classList.add('tv-mob-dragging');
            }

            if (hasActions) {
                actionsEl.classList.add('tv-confirm-compact');
                if (actionsEl.dataset) actionsEl.dataset.theme = isDarkPos ? 'dark' : 'light';
                if (isDragGhost) actionsEl.classList.add('tv-mob-dragging');
                if (!hasBar) {
                    actionsEl.setAttribute('data-mob-solo', '1');
                    actionsEl.setAttribute('data-mob-title', mobTitle);
                }
                actionsEl.style.width = `${cardW}px`;
                actionsEl.style.maxWidth = `${cardW}px`;
                actionsEl.style.left = '50%';
                actionsEl.style.transform = 'translateX(-50%)';
                actionsEl.style.flexDirection = 'row';
                actionsEl.style.background = isDarkPos ? '#181c27' : '#ffffff';
                actionsEl.style.boxShadow = sheetShadow;
                actionsEl.style.borderRadius = hasBar ? '0px 0px 18px 18px' : '18px';
                actionsEl.style.borderLeft = `1px solid ${hairC}`;
                actionsEl.style.borderRight = `1px solid ${hairC}`;
                actionsEl.style.borderBottom = `1px solid ${hairC}`;
                actionsEl.style.borderTop = `1px solid ${hairC}`;
            }

            if (hasBar) {
                bar.style.width = `${cardW}px`;
                bar.style.maxWidth = `${cardW}px`;
                bar.style.left = '50%';
                bar.style.transform = 'translateX(-50%)';
                bar.style.flexDirection = 'row';
                bar.style.background = isDarkPos ? '#181c27' : '#ffffff';
                bar.style.boxShadow = sheetShadow;
                bar.style.borderRadius = hasActions ? '18px 18px 0px 0px' : '18px';
                bar.style.borderLeft = `1px solid ${hairC}`;
                bar.style.borderRight = `1px solid ${hairC}`;
                bar.style.borderTop = `1px solid ${hairC}`;
                bar.style.borderBottom = hasActions ? 'none' : `1px solid ${hairC}`;
            }

            const actH = hasActions ? Math.ceil((typeof actionsEl.getBoundingClientRect === 'function' ? actionsEl.getBoundingClientRect().height : 0) || 56) : 0;
            const barH = hasBar ? Math.ceil((typeof bar.getBoundingClientRect === 'function' ? bar.getBoundingClientRect().height : 0) || (isCollapsedMob ? 36 : 90)) : 0;
            const totalMobH = barH + actH;
            const topMin = Math.max(48, (coords && Number.isFinite(coords.minTop)) ? coords.minTop : 48);
            const manualSide = ui && (ui._mobSheetDockPos === 'top' || ui._mobSheetDockPos === 'bottom') ? ui._mobSheetDockPos : null;
            let dockTopMob = manualSide === 'top';
            if (!manualSide && m.kbInset <= 60 && coords && Number.isFinite(coords.boxBottom) && Number.isFinite(coords.boxTop)) {
                const bottomZoneTop = m.vh - m.bottomOffset - totalMobH;
                if (coords.boxBottom > bottomZoneTop - 10 && (topMin + totalMobH + 10) < coords.boxTop) {
                    dockTopMob = true;
                }
            }

            if (hasBar) {
                let tools = bar.querySelector('.tv-mob-sheet-tools');
                let flipBtn = tools && tools.querySelector('#tv-mob-sheet-flip');
                let colBtn = tools && tools.querySelector('#tv-mob-sheet-collapse');
                if (!tools || !flipBtn || !colBtn) {
                    if (tools) tools.remove();
                    tools = document.createElement('span');
                    tools.className = 'tv-mob-sheet-tools';
                    flipBtn = document.createElement('button');
                    flipBtn.type = 'button';
                    flipBtn.id = 'tv-mob-sheet-flip';
                    colBtn = document.createElement('button');
                    colBtn.type = 'button';
                    colBtn.id = 'tv-mob-sheet-collapse';
                    tools.appendChild(flipBtn);
                    tools.appendChild(colBtn);
                    bar.appendChild(tools);
                }
                flipBtn.title = dockTopMob ? 'Move sheet to bottom' : 'Move sheet to top';
                flipBtn.setAttribute('aria-label', flipBtn.title);
                flipBtn.textContent = dockTopMob ? '↓' : '↑';
                flipBtn.onclick = (ev) => {
                    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                    if (!ui) return;
                    ui._mobSheetDockPos = dockTopMob ? 'bottom' : 'top';
                    positionCompactConfirmBar(ui, bar, actionsEl, coords, hasActions);
                };
                colBtn.title = isCollapsedMob ? 'Expand controls' : 'Minimize to drag chart lines';
                colBtn.setAttribute('aria-label', colBtn.title);
                colBtn.textContent = isCollapsedMob ? '▴' : '▾';
                colBtn.onclick = (ev) => {
                    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                    if (!ui) return;
                    ui._mobSheetCollapsed = !ui._mobSheetCollapsed;
                    positionCompactConfirmBar(ui, bar, actionsEl, coords, hasActions);
                };
                if (!bar._tvMobSwipeBound) {
                    bar._tvMobSwipeBound = true;
                    let swY = null;
                    bar.addEventListener('pointerdown', (ev) => {
                        if (ev && ev.target && !ev.target.closest('input, select, button')) swY = ev.clientY;
                    }, { passive: true });
                    bar.addEventListener('pointerup', (ev) => {
                        if (swY == null || !ev) return;
                        const dy = ev.clientY - swY;
                        swY = null;
                        if (Math.abs(dy) >= 24 && ui && ui._pendingTargetConfirm) {
                            const wantCol = dockTopMob ? (dy < -24) : (dy > 24);
                            if (Boolean(ui._mobSheetCollapsed) !== wantCol) {
                                ui._mobSheetCollapsed = wantCol;
                                if (typeof ui._positionTargetConfirmBar === 'function') ui._positionTargetConfirmBar(bar, ui._pendingTargetConfirm);
                            }
                        }
                    }, { passive: true });
                }
            }

            if (dockTopMob) {
                if (hasBar) {
                    bar.style.top = `${topMin}px`;
                    bar.style.bottom = 'auto';
                }
                if (hasActions) {
                    actionsEl.style.top = hasBar ? `${topMin + Math.max(0, barH - 1)}px` : `${topMin}px`;
                    actionsEl.style.bottom = 'auto';
                }
            } else {
                if (hasActions) {
                    actionsEl.style.top = 'auto';
                    actionsEl.style.bottom = `calc(${m.bottomOffset}px + env(safe-area-inset-bottom, 0px))`;
                }
                if (hasBar) {
                    bar.style.top = 'auto';
                    bar.style.bottom = `calc(${m.bottomOffset + Math.max(0, actH - 1)}px + env(safe-area-inset-bottom, 0px))`;
                }
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function _resolveShiftLineForPending(pending, opts = {}) {
        if (!pending) return null;
        if (pending.actionType === 'pool_add_qty') {
            if (pending.lineObj) return pending.lineObj;
            if (pending.data) return pending.isTpEdit ? pending.data.tpLine : pending.data.slLine;
            return null;
        }
        if (pending.actionType === 'modify_dyn_sl' || pending.slMode === 'dyn') {
            if (pending.data && pending.data.dynSlLine) return pending.data.dynSlLine;
            const cand = pending.lineObj;
            if (cand && (!pending.data || (cand !== pending.data.posLine && cand !== pending.data.line))) return cand;
            return null;
        }
        if (pending.actionType === 'modify_target' || pending.actionType === 'modify_pending_target') {
            if (pending.data) {
                const roleLine = pending.isTpEdit ? pending.data.tpLine : pending.data.slLine;
                if (roleLine) return roleLine;
            }
            const cand = pending.lineObj;
            if (cand && (!pending.data || (cand !== pending.data.posLine && cand !== pending.data.line))) return cand;
            return null;
        }
        let shiftLine = pending.lineObj;
        if (shiftLine && shiftLine._line && shiftLine._line._removed) shiftLine = null;
        if (!shiftLine && pending.data) {
            const isClosePos = pending.actionType === 'close_position';
            const isCancelOrder = pending.actionType === 'cancel_order';
            const isEditBoth = pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order';
            if (isClosePos || isEditBoth) shiftLine = pending.data.posLine || pending.data.line;
            else if (isCancelOrder) shiftLine = pending.data.line;
        }
        return shiftLine;
    }

    function _getSlotMetricsFromCard(ui, lineObj, coords, minOuterH = 0) {
        let outerH = 21;
        let boxTop = null;
        let boxBottom = null;
        if (coords && Number.isFinite(coords.rawBoxTop) && Number.isFinite(coords.rawBoxBottom)) {
            boxTop = coords.rawBoxTop;
            boxBottom = coords.rawBoxBottom;
            outerH = Math.max(10, Math.round(boxBottom - boxTop));
        } else if (coords && Number.isFinite(coords.boxTop) && Number.isFinite(coords.boxBottom)) {
            boxTop = coords.boxTop;
            boxBottom = coords.boxBottom;
            outerH = Math.max(10, Math.round(boxBottom - boxTop));
        } else if (lineObj && ui && typeof ui._getLineCanvasHitMetrics === 'function') {
            const m = ui._getLineCanvasHitMetrics(lineObj);
            if (m && m.cache && Number.isFinite(m.cache.top) && Number.isFinite(m.cache.bottom)) {
                outerH = Math.max(10, Math.round(m.cache.bottom - m.cache.top));
            }
        }
        if (minOuterH > outerH) {
            if (Number.isFinite(boxTop) && Number.isFinite(boxBottom)) {
                const cy = (boxTop + boxBottom) / 2;
                boxTop = cy - minOuterH / 2;
                boxBottom = cy + minOuterH / 2;
            }
            outerH = minOuterH;
        }
        const innerH = Math.max(9, outerH - 2);
        const ctlH = Math.max(8, innerH - 3);
        const fs = Math.max(8, Math.min(11, Math.floor((innerH - 4) * 0.72 * 10) / 10));
        const scale = Math.max(0.68, Math.min(1.04, innerH / 19));
        return { outerH, innerH, ctlH, fs, scale, boxTop, boxBottom };
    }

    function _applySlotCssVars(el, sm, squeezed = false) {
        if (!el || !sm) return;
        el.style.setProperty('--tv-slot-h', `${sm.innerH}px`);
        el.style.setProperty('--tv-slot-ctl-h', `${sm.ctlH}px`);
        el.style.setProperty('--tv-slot-fs', `${sm.fs}px`);
        el.style.setProperty('--tv-slot-scale', String(sm.scale));
        if (squeezed) el.classList.add('tv-slot-squeezed');
        else el.classList.remove('tv-slot-squeezed');
    }

    function _forceCardRedrawSafe(ui, lineObj) {
        if (!ui || !lineObj) return;
        try {
            const src = lineObj._line;
            if (src && typeof src.updateAllViewsAndRedraw === 'function') {
                src.updateAllViewsAndRedraw({
                    sourceId: typeof src.id === 'function' ? src.id() : '',
                    type: 'source-changed',
                });
            }
        } catch (_) {}
        if (typeof ui._forceLineRedraw === 'function') ui._forceLineRedraw(lineObj);
    }

    function applyConfirmCardExpandSlot(ui, pending, bar, actionsEl, opts = {}) {
        if (!ui || !pending || !bar) return false;
        const clearPrevShift = () => {
            if (pending._shiftLineObj) {
                const prevLine = pending._shiftLineObj;
                pending._shiftRightPx = 0;
                pending._shiftLineObj = null;
                _forceCardRedrawSafe(ui, prevLine);
            } else {
                pending._shiftRightPx = 0;
            }
        };
        const isEditBothType = pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order';
        const isDestructive = Boolean(
            opts.isDestructive ||
            pending.actionType === 'close_position' ||
            pending.actionType === 'cancel_order' ||
            (!isEditBothType && pending.nextPrice === 0)
        );
        const isErr = Boolean(opts.isErr || pending.status === 'error');
        const isLeftCard = Boolean(pending.data && ui._isLeftSideOrderData && ui._isLeftSideOrderData(pending.data));
        const isWide = (window.innerWidth || 1200) > 680;
        if (isErr || !isWide || (isLeftCard && isDestructive)) {
            clearPrevShift();
            return false;
        }
        const shiftLine = _resolveShiftLineForPending(pending, opts);
        if (!shiftLine) {
            clearPrevShift();
            return false;
        }
        if (shiftLine._tvClusterHiddenPeer || (Number.isFinite(shiftLine._tvGroupOpacity) && shiftLine._tvGroupOpacity <= 0.01)) {
            shiftLine._tvClusterHiddenPeer = false;
            shiftLine._tvGroupOpacity = 1;
            refreshOrderGroupHighlight(ui);
        }
        const pCtx = ui._getLinePaneContext ? ui._getLinePaneContext(shiftLine) : null;
        const paneW = (pCtx && Number.isFinite(pCtx.paneWidth) && pCtx.paneWidth > 0) ? pCtx.paneWidth : (window.innerWidth || 1200);
        const isEditNormalSize = Boolean(!isDestructive && pending.nextPrice !== 0);
        const editMinH = isEditNormalSize ? 24 : 0;
        const sm = _getSlotMetricsFromCard(ui, shiftLine, null, editMinH);
        const hasBar = Boolean(bar && bar.style.display !== 'none');
        const hasAct = Boolean(actionsEl && actionsEl.style.display !== 'none');
        const hadBarInCard = bar.classList.contains('tv-confirm-in-card');
        const hadBarSqueezed = bar.classList.contains('tv-slot-squeezed');
        const hadActInCard = Boolean(actionsEl && actionsEl.classList.contains('tv-confirm-in-card'));
        const prevBarW = bar.style.width;
        const prevBarPad = bar.style.padding;
        const prevBarGap = bar.style.gap;
        const prevActW = actionsEl ? actionsEl.style.width : '';

        const padX = Math.max(3, Math.round(5 * sm.scale));
        const gapX = Math.max(2, Math.round(3 * sm.scale));
        const measureSlot = (useSqueezed) => {
            if (hasBar) {
                bar.classList.add('tv-confirm-in-card');
                _applySlotCssVars(bar, sm, useSqueezed);
                bar.style.width = 'auto';
                bar.style.padding = `0 ${padX}px`;
                bar.style.gap = `${gapX}px`;
            }
            if (hasAct && actionsEl) {
                actionsEl.classList.add('tv-confirm-in-card');
                _applySlotCssVars(actionsEl, sm, useSqueezed);
                actionsEl.style.width = 'auto';
                actionsEl.style.minWidth = '0';
                actionsEl.style.justifyContent = 'center';
            }
            const bW = hasBar ? Math.ceil((typeof bar.getBoundingClientRect === 'function' ? bar.getBoundingClientRect().width : 0) || bar.scrollWidth || 0) : 0;
            const aW = (hasAct && actionsEl) ? Math.ceil((typeof actionsEl.getBoundingClientRect === 'function' ? actionsEl.getBoundingClientRect().width : 0) || actionsEl.scrollWidth || 0) : 0;
            return { bW, aW, rawTotal: Math.ceil(bW + aW) };
        };

        let baseCardW = 140;
        try {
            const hm = ui._getLineCanvasHitMetrics ? ui._getLineCanvasHitMetrics(shiftLine) : null;
            if (hm && hm.cache && Number.isFinite(hm.cache.left) && Number.isFinite(hm.cache.right)) {
                const chipSpan = (Number.isFinite(hm.cache._uiSlotLeft) && Number.isFinite(hm.cache._uiSlotRight))
                    ? Math.max(0, hm.cache._uiSlotRight - hm.cache._uiSlotLeft)
                    : 0;
                const curSlot = Math.max(Number(shiftLine._tvAppliedSlotPx || 0), chipSpan);
                const curTrashW = isDestructive ? Number(hm.cache._uiCloseW || 0) : 0;
                baseCardW = Math.max(96, Math.round((hm.cache.right - hm.cache.left) - curSlot - curTrashW) + 20);
            }
        } catch (_) {}
        const availSlotW = Math.max(0, paneW - baseCardW);
        let meas = measureSlot(sm.innerH <= 16);
        let useSqueezed = sm.innerH <= 16;
        if (!useSqueezed && meas.rawTotal > availSlotW) {
            useSqueezed = true;
            meas = measureSlot(true);
        }

        if (hasBar && !hadBarInCard) bar.classList.remove('tv-confirm-in-card');
        if (hasBar && !hadBarSqueezed) bar.classList.remove('tv-slot-squeezed');
        if (hasBar) {
            bar.style.width = prevBarW;
            bar.style.padding = prevBarPad;
            bar.style.gap = prevBarGap;
        }
        if (actionsEl) {
            if (!hadActInCard) actionsEl.classList.remove('tv-confirm-in-card');
            actionsEl.style.width = prevActW;
        }

        const needW = (!hasBar && hasAct) ? (Math.max(24, meas.aW) + 4) : (meas.rawTotal + 5);
        if (!(needW > 0) || needW > availSlotW) {
            clearPrevShift();
            return false;
        }
        if (pending._shiftLineObj && pending._shiftLineObj !== shiftLine) {
            const prevLine = pending._shiftLineObj;
            pending._shiftRightPx = 0;
            pending._shiftLineObj = null;
            _forceCardRedrawSafe(ui, prevLine);
        }
        pending._shiftLineObj = shiftLine;
        pending._shiftRightPx = needW;
        pending._inCardBarW = meas.bW;
        pending._inCardActW = meas.aW;
        pending._inCardSqueezed = useSqueezed;
        _forceCardRedrawSafe(ui, shiftLine);
        return true;
    }

    function positionDesktopConfirmSlot(ui, bar, actionsEl, pending, coords, hasBar, hasActions) {
        if (!ui || !coords || !pending) return false;
        const setIf = (el, prop, val) => { if (el && el.style[prop] !== val) el.style[prop] = val; };
        const isDarkPos = Boolean(ui.getTheme && ui.getTheme().isDark);
        const hairC = isDarkPos ? 'rgba(255,255,255,0.12)' : 'rgba(19,23,34,0.10)';
        const isLeftCard = Boolean(pending.data && ui._isLeftSideOrderData && ui._isLeftSideOrderData(pending.data));
        const isEditBothSlot = pending.actionType === 'edit_both' || pending.actionType === 'edit_pending_order';
        const isDestructiveSlot = Boolean(pending.actionType === 'close_position' || pending.actionType === 'cancel_order' || (!isEditBothSlot && pending.nextPrice === 0));
        if (!pending._shiftLineObj && !pending._tryingAutoExpandSlot && pending.status !== 'error') {
            const resolvedNow = _resolveShiftLineForPending(pending);
            if (resolvedNow) {
                pending._tryingAutoExpandSlot = true;
                try { applyConfirmCardExpandSlot(ui, pending, bar, actionsEl, { isDestructive: isDestructiveSlot }); } catch (_) {}
                pending._tryingAutoExpandSlot = false;
            }
        }
        const rawSlotW = (Number.isFinite(coords.slotLeft) && Number.isFinite(coords.slotRight)) ? (coords.slotRight - coords.slotLeft) : 0;
        const wantSlotPx = Number(pending._shiftRightPx || 0);
        const curAppliedSlotPx = pending._shiftLineObj ? Number(pending._shiftLineObj._tvAppliedSlotPx || 0) : 0;
        const editTargetAd = pending._shiftLineObj || pending.lineObj;
        const editTargetVisible = !(editTargetAd && Number.isFinite(editTargetAd._tvGroupOpacity) && editTargetAd._tvGroupOpacity <= 0.01);
        const needMinSlotW = isDestructiveSlot
            ? 16
            : Math.max(40, Math.min(Number(pending._inCardBarW || 0) + Number(pending._inCardActW || 0) - 10, wantSlotPx > 0 ? wantSlotPx - 12 : 40));
        const slotAllowed = !(isLeftCard && isDestructiveSlot);
        const appliedSlotReady = slotAllowed && !(pending._shiftLineObj && wantSlotPx > 0 && curAppliedSlotPx < wantSlotPx - 12);
        const hasSlot = Boolean(
            slotAllowed &&
            editTargetVisible &&
            appliedSlotReady &&
            Number.isFinite(coords.slotLeft) &&
            Number.isFinite(coords.slotRight) &&
            rawSlotW >= needMinSlotW
        );

        const isEditNormalSize = Boolean(!isDestructiveSlot && pending.nextPrice !== 0);
        const editMinH = isEditNormalSize ? 24 : 0;
        const sm = _getSlotMetricsFromCard(ui, pending.lineObj, coords, editMinH);
        const bTop = Number.isFinite(sm.boxTop) ? sm.boxTop : coords.boxTop;
        const rawBot = Number.isFinite(sm.boxBottom) ? sm.boxBottom : (bTop + sm.outerH);
        const cardTopNum = Math.ceil(bTop + 1);
        const cardInnerH = Math.max(8, Math.floor(rawBot - 1) - cardTopNum);
        const cardH = `${cardInnerH}px`;
        const cardTop = `${cardTopNum}px`;

        if (bar) {
            bar.classList.remove('tv-confirm-in-card');
            bar.classList.remove('tv-slot-squeezed');
            setIf(bar, 'width', 'auto');
        }
        if (actionsEl) {
            actionsEl.classList.remove('tv-confirm-in-card');
            setIf(actionsEl, 'width', 'auto');
        }

        if (hasSlot && (hasBar || hasActions)) {
            const slotAtLeftEdge = Number.isFinite(coords.badgeLeft) && Math.abs(coords.slotLeft - coords.badgeLeft) <= 2;
            const slotAtRightEdge = Number.isFinite(coords.badgeRight) && Math.abs(coords.slotRight - coords.badgeRight) <= 2;
            const insetL = slotAtLeftEdge ? 4 : 0;
            const insetR = slotAtRightEdge ? 4 : 0;
            const effSlotLeft = Math.round(coords.slotLeft) + insetL;
            const effSlotRight = Math.round(coords.slotRight) - insetR;
            const slotTotalW = Math.max(20, effSlotRight - effSlotLeft);
            const squeezed = Boolean(pending._inCardSqueezed || cardInnerH <= 16);
            const padX = Math.max(3, Math.round(5 * sm.scale));
            const gapX = Math.max(2, Math.round(3 * sm.scale));
            const actDir = (actionsEl && actionsEl.dataset && actionsEl.dataset.flexDir) ? actionsEl.dataset.flexDir : 'row-reverse';
            if (hasBar) {
                bar.classList.add('tv-confirm-in-card');
                _applySlotCssVars(bar, sm, squeezed);
            }
            if (hasActions && actionsEl) {
                actionsEl.classList.add('tv-confirm-in-card');
                _applySlotCssVars(actionsEl, sm, squeezed);
            }
            const isLeftSwap = Boolean(pending.actionType === 'edit_pending_order' && isLeftCard);
            if (hasBar && hasActions && actionsEl) {
                const measAct = Math.ceil((typeof actionsEl.getBoundingClientRect === 'function' ? actionsEl.getBoundingClientRect().width : 0) || pending._inCardActW || 44);
                const actW = Math.min(Math.max(24, measAct), Math.max(24, slotTotalW - 40));
                const barW = Math.max(36, slotTotalW - actW);
                const barLeft = isLeftSwap ? Math.round(effSlotLeft + actW) : effSlotLeft;
                const actLeft = isLeftSwap ? effSlotLeft : Math.round(effSlotLeft + barW);
                const actRightRem = isLeftSwap ? actW : (slotTotalW - barW);

                const slotBg = isDarkPos ? '#1e222d' : '#ffffff';
                setIf(bar, 'zIndex', '10062');
                setIf(actionsEl, 'zIndex', '10062');
                setIf(bar, 'top', cardTop);
                setIf(bar, 'left', `${barLeft}px`);
                setIf(bar, 'width', `${barW}px`);
                setIf(bar, 'height', cardH);
                setIf(bar, 'bottom', 'auto');
                setIf(bar, 'transform', 'none');
                setIf(bar, 'padding', `0 ${padX}px`);
                setIf(bar, 'gap', `${gapX}px`);
                setIf(bar, 'borderRadius', '0px');
                setIf(bar, 'border', 'none');
                setIf(bar, 'borderLeft', (!isLeftSwap && slotAtLeftEdge) ? 'none' : `1px solid ${hairC}`);
                setIf(bar, 'background', slotBg);
                setIf(bar, 'boxShadow', 'none');
                setIf(bar, 'maxWidth', 'none');
                setIf(bar, 'overflowX', 'hidden');
                setIf(bar, 'flexDirection', 'row');

                setIf(actionsEl, 'top', cardTop);
                setIf(actionsEl, 'left', `${actLeft}px`);
                setIf(actionsEl, 'width', `${actRightRem}px`);
                setIf(actionsEl, 'height', cardH);
                setIf(actionsEl, 'bottom', 'auto');
                setIf(actionsEl, 'transform', 'none');
                setIf(actionsEl, 'borderRadius', '0px');
                setIf(actionsEl, 'border', 'none');
                setIf(actionsEl, 'borderLeft', (isLeftSwap && slotAtLeftEdge) ? 'none' : `1px solid ${hairC}`);
                setIf(actionsEl, 'background', slotBg);
                setIf(actionsEl, 'boxShadow', 'none');
                setIf(actionsEl, 'flexDirection', actDir);
                return true;
            }
            if (hasBar) {
                const slotBg = isDarkPos ? '#1e222d' : '#ffffff';
                setIf(bar, 'zIndex', '10062');
                setIf(bar, 'top', cardTop);
                setIf(bar, 'left', `${effSlotLeft}px`);
                setIf(bar, 'width', `${slotTotalW}px`);
                setIf(bar, 'height', cardH);
                setIf(bar, 'bottom', 'auto');
                setIf(bar, 'transform', 'none');
                setIf(bar, 'padding', `0 ${padX}px`);
                setIf(bar, 'gap', `${gapX}px`);
                setIf(bar, 'borderRadius', '0px');
                setIf(bar, 'border', 'none');
                setIf(bar, 'borderLeft', slotAtLeftEdge ? 'none' : `1px solid ${hairC}`);
                setIf(bar, 'background', slotBg);
                setIf(bar, 'boxShadow', 'none');
                setIf(bar, 'maxWidth', 'none');
                setIf(bar, 'overflowX', 'hidden');
                setIf(bar, 'flexDirection', 'row');
                return true;
            }
            if (hasActions && actionsEl) {
                const slotBg = isDarkPos ? '#1e222d' : '#ffffff';
                const measuredActW = Math.ceil((typeof actionsEl.getBoundingClientRect === 'function' ? actionsEl.getBoundingClientRect().width : 0) || 0);
                const desiredActW = (Number(pending._inCardActW) > 0)
                    ? Math.max(24, Math.round(pending._inCardActW))
                    : (measuredActW > 0 ? Math.max(24, measuredActW) : 32);
                if (desiredActW > slotTotalW + 2 && pending._shiftLineObj) {
                    const nextShiftPx = desiredActW + insetL + insetR + 2;
                    if (Number(pending._shiftRightPx || 0) < nextShiftPx) {
                        pending._shiftRightPx = nextShiftPx;
                        _forceCardRedrawSafe(ui, pending._shiftLineObj);
                    }
                }
                const targetActW = (Math.abs(slotTotalW - desiredActW) <= 6) ? slotTotalW : Math.min(slotTotalW, desiredActW);
                const actLeft = isLeftCard
                    ? effSlotLeft
                    : Math.max(effSlotLeft, Math.round(effSlotRight - targetActW));
                const touchesLeftOuter = slotAtLeftEdge && (actLeft <= effSlotLeft + 1);
                setIf(actionsEl, 'zIndex', '10062');
                setIf(actionsEl, 'top', cardTop);
                setIf(actionsEl, 'left', `${actLeft}px`);
                setIf(actionsEl, 'width', `${targetActW}px`);
                setIf(actionsEl, 'height', cardH);
                setIf(actionsEl, 'bottom', 'auto');
                setIf(actionsEl, 'transform', 'none');
                setIf(actionsEl, 'borderRadius', '0px');
                setIf(actionsEl, 'border', 'none');
                setIf(actionsEl, 'borderLeft', touchesLeftOuter ? 'none' : `1px solid ${hairC}`);
                setIf(actionsEl, 'background', slotBg);
                setIf(actionsEl, 'boxShadow', 'none');
                setIf(actionsEl, 'justifyContent', 'flex-end');
                setIf(actionsEl, 'flexDirection', (isDestructiveSlot && !isLeftCard && actDir === 'row-reverse') ? 'row-reverse' : 'row');
                return true;
            }
        }
        // Desktop docked / pre-canvas fallback when card slot is unavailable or pending frame 0
        const hPx = `${hasBar ? Math.max(22, Math.min(24, Math.round(coords.lineH || 22))) : Math.max(18, Math.round(coords.lineH || 21))}px`;
        const borderC = (bar && bar.dataset && (bar.dataset.outerBorderColor || bar.dataset.borderColor)) || '#d1d4dc';
        const actBorderC = (actionsEl && actionsEl.dataset && actionsEl.dataset.borderColor) ? actionsEl.dataset.borderColor : borderC;
        const dockBg = (bar && bar.dataset && bar.dataset.bgColor) || (isDarkPos ? '#1e222d' : '#ffffff');
        const dockShadow = isDarkPos ? '0 2px 10px rgba(0,0,0,0.38)' : '0 2px 8px rgba(19,23,34,0.10)';
        const restoreDockedChrome = (el, sideBorderC) => {
            if (!el) return;
            setIf(el, 'background', dockBg);
            setIf(el, 'boxShadow', dockShadow);
            setIf(el, 'borderTop', `1px solid ${sideBorderC}`);
            setIf(el, 'borderBottom', `1px solid ${sideBorderC}`);
        };
        const barRect = (hasBar && typeof bar.getBoundingClientRect === 'function') ? bar.getBoundingClientRect() : null;
        const barW = (barRect && barRect.width > 0) ? barRect.width : 170;

        if (hasActions && !hasBar) {
            const actRect = (typeof actionsEl.getBoundingClientRect === 'function') ? actionsEl.getBoundingClientRect() : null;
            const actW = (actRect && actRect.width > 0) ? actRect.width : 32;
            const hasBadge = Number.isFinite(coords.badgeLeft) && Number.isFinite(coords.badgeRight);
            const minLeft = coords.minLeft || 6;
            const winRight = Math.max(coords.viewRight || 0, window.innerWidth || 1200) - 6;
            setIf(actionsEl, 'width', 'auto');
            const shiftHm = (!isLeftCard && hasBadge && Number(pending._shiftRightPx || 0) > 0 && pending._shiftLineObj && ui._getLineCanvasHitMetrics)
                ? ui._getLineCanvasHitMetrics(pending._shiftLineObj)
                : null;
            const sc = shiftHm && shiftHm.cache;
            const scSlotW = (sc && Number.isFinite(sc._uiSlotLeft) && Number.isFinite(sc._uiSlotRight))
                ? (sc._uiSlotRight - sc._uiSlotLeft)
                : 0;
            if (!isLeftCard && hasBadge && sc && scSlotW >= actW - 2) {
                const actTop = Math.max(coords.minTop || 6, Math.round(coords.boxTop + 1));
                const paneOffX = (Number.isFinite(coords.badgeLeft) && Number.isFinite(sc.left))
                    ? (coords.badgeLeft - sc.left)
                    : 0;
                const actLeft = Math.max(minLeft, Math.round(paneOffX + sc._uiSlotLeft + 4));
                setIf(actionsEl, 'top', `${actTop}px`);
                setIf(actionsEl, 'left', `${actLeft}px`);
                setIf(actionsEl, 'height', cardH);
                setIf(actionsEl, 'bottom', 'auto');
                setIf(actionsEl, 'transform', 'none');
                setIf(actionsEl, 'borderRadius', '0px');
                setIf(actionsEl, 'border', 'none');
                setIf(actionsEl, 'borderLeft', `1px solid ${hairC}`);
                const actFlexFallback = (actionsEl && actionsEl.dataset && actionsEl.dataset.flexDir === 'row-reverse') ? 'row-reverse' : 'row';
                setIf(actionsEl, 'flexDirection', isDestructiveSlot ? actFlexFallback : 'row');
                return true;
            }
            const actTop = hasBadge ? Math.max(coords.minTop || 6, Math.round(coords.boxTop)) : coords.top;
            const actLeft = hasBadge
                ? (!isLeftCard
                    ? Math.round((coords.badgeLeft - actW - 4 >= minLeft) ? (coords.badgeLeft - actW - 4) : Math.min(winRight - actW, coords.badgeRight + 4))
                    : Math.round((coords.badgeRight + 4 <= winRight - actW) ? (coords.badgeRight + 4) : Math.max(minLeft, coords.badgeLeft - actW - 4)))
                : coords.left;
            setIf(actionsEl, 'top', `${actTop}px`);
            setIf(actionsEl, 'left', `${actLeft}px`);
            setIf(actionsEl, 'height', hPx);
            setIf(actionsEl, 'bottom', 'auto');
            setIf(actionsEl, 'transform', 'none');
            setIf(actionsEl, 'borderRadius', '4px');
            setIf(actionsEl, 'border', `1px solid ${actBorderC}`);
            setIf(actionsEl, 'flexDirection', (actionsEl.dataset && actionsEl.dataset.flexDir === 'row') ? 'row' : 'row-reverse');
            return true;
        }

        const dockedActDir = (actionsEl && actionsEl.dataset && actionsEl.dataset.safeDefaultFirst === '1') ? 'row' : 'row-reverse';
        if (hasActions && Number.isFinite(coords.badgeLeft) && Number.isFinite(coords.badgeRight)) {
            const actRect = (typeof actionsEl.getBoundingClientRect === 'function') ? actionsEl.getBoundingClientRect() : null;
            const actW = (actRect && actRect.width > 0) ? actRect.width : 48;
            const dockedTop = Math.max(coords.minTop || 6, Math.round(coords.boxTop));
            const viewMaxR = (coords.viewRight || (window.innerWidth || 1200)) - 6;
            const minL = coords.minLeft || 6;
            const isLimitPend = Boolean(pending.actionType === 'edit_pending_order' || pending.actionType === 'modify_pending_target' || (isLeftCard && pending.actionType !== 'close_position' && pending.actionType !== 'cancel_order'));
            const dockRightSide = coords.dockSide === 'right' || (isLeftCard && coords.badgeLeft - barW - actW - 8 < minL);
            if (actionsEl.dataset) actionsEl.dataset.flexDir = dockedActDir;
            restoreDockedChrome(bar, borderC);
            restoreDockedChrome(actionsEl, actBorderC);
            if (dockRightSide) {
                const startX = Math.max(minL, Math.round(coords.badgeRight + 5));
                const firstEl = isLimitPend ? actionsEl : bar;
                const secondEl = isLimitPend ? bar : actionsEl;
                const firstW = isLimitPend ? actW : barW;
                const secondW = isLimitPend ? barW : actW;
                const availBarMax = Math.max(96, viewMaxR - startX - actW + 1);
                const effBarW = Math.min(barW, availBarMax);
                const effFirstW = isLimitPend ? actW : effBarW;
                const effSecondW = isLimitPend ? effBarW : actW;
                const clampedStart = isLeftCard ? startX : Math.max(minL, Math.min(viewMaxR - effFirstW - effSecondW + 1, startX));
                const secondLeft = Math.round(clampedStart + effFirstW - 1);
                setIf(bar, 'maxWidth', `${availBarMax}px`);
                setIf(bar, 'overflowX', 'auto');
                setIf(firstEl, 'top', `${dockedTop}px`);
                setIf(firstEl, 'left', `${clampedStart}px`);
                setIf(firstEl, 'height', hPx);
                setIf(firstEl, 'bottom', 'auto');
                setIf(firstEl, 'transform', 'none');
                setIf(firstEl, 'borderRadius', '4px 0px 0px 4px');
                setIf(firstEl, 'borderRight', 'none');
                setIf(firstEl, 'borderLeft', `1px solid ${isLimitPend ? actBorderC : borderC}`);
                setIf(firstEl, 'flexDirection', isLimitPend ? dockedActDir : 'row');

                setIf(secondEl, 'top', `${dockedTop}px`);
                setIf(secondEl, 'left', `${secondLeft}px`);
                setIf(secondEl, 'height', hPx);
                setIf(secondEl, 'bottom', 'auto');
                setIf(secondEl, 'transform', 'none');
                setIf(secondEl, 'borderRadius', '0px 4px 4px 0px');
                setIf(secondEl, 'borderRight', `1px solid ${isLimitPend ? borderC : actBorderC}`);
                setIf(secondEl, 'borderLeft', `1px solid ${hairC}`);
                setIf(secondEl, 'flexDirection', isLimitPend ? 'row' : dockedActDir);
                return true;
            }
            const actLeft = Math.max(minL, Math.round(coords.badgeLeft - actW - 5));
            const availLeftBarMax = Math.max(96, actLeft - minL + 1);
            const effLeftBarW = Math.min(barW, availLeftBarMax);
            const infoLeft = Math.max(minL, Math.round(actLeft - effLeftBarW + 1));
            setIf(bar, 'maxWidth', `${availLeftBarMax}px`);
            setIf(bar, 'overflowX', 'auto');
            setIf(actionsEl, 'top', `${dockedTop}px`);
            setIf(actionsEl, 'left', `${actLeft}px`);
            setIf(actionsEl, 'height', hPx);
            setIf(actionsEl, 'bottom', 'auto');
            setIf(actionsEl, 'transform', 'none');
            setIf(actionsEl, 'borderRadius', '0px 4px 4px 0px');
            setIf(actionsEl, 'borderRight', `1px solid ${actBorderC}`);
            setIf(actionsEl, 'borderLeft', `1px solid ${hairC}`);
            setIf(actionsEl, 'flexDirection', dockedActDir);

            setIf(bar, 'top', `${dockedTop}px`);
            setIf(bar, 'left', `${infoLeft}px`);
            setIf(bar, 'height', hPx);
            setIf(bar, 'bottom', 'auto');
            setIf(bar, 'transform', 'none');
            setIf(bar, 'borderRadius', '4px 0px 0px 4px');
            setIf(bar, 'borderRight', 'none');
            setIf(bar, 'borderLeft', `1px solid ${borderC}`);
            setIf(bar, 'flexDirection', 'row');
            return true;
        }

        const topPx = `${coords.top}px`;
        const leftPx = `${coords.left}px`;
        setIf(bar, 'top', topPx);
        setIf(bar, 'left', leftPx);
        setIf(bar, 'height', hPx);
        setIf(bar, 'bottom', 'auto');
        setIf(bar, 'transform', 'none');
        if (hasActions) {
            const actLeft = Math.round(coords.left + barW - 1);
            if (actionsEl.dataset) actionsEl.dataset.flexDir = dockedActDir;
            bar.style.borderRadius = '4px 0px 0px 4px';
            bar.style.borderRight = 'none';
            bar.style.borderLeft = `1px solid ${borderC}`;
            bar.style.flexDirection = 'row';
            actionsEl.style.top = topPx;
            actionsEl.style.left = `${actLeft}px`;
            actionsEl.style.height = hPx;
            actionsEl.style.bottom = 'auto';
            actionsEl.style.transform = 'none';
            actionsEl.style.borderRadius = '0px 4px 4px 0px';
            actionsEl.style.borderRight = `1px solid ${actBorderC}`;
            actionsEl.style.borderLeft = `1px solid ${hairC}`;
            actionsEl.style.flexDirection = dockedActDir;
        } else {
            restoreDockedChrome(bar, borderC);
            bar.style.maxWidth = 'calc(100vw - 16px)';
            bar.style.overflowX = 'visible';
            bar.style.borderRadius = '4px';
            bar.style.flexDirection = 'row';
            bar.style.borderRight = `1px solid ${borderC}`;
            bar.style.borderLeft = `1px solid ${borderC}`;
        }
        return true;
    }

    function renderLineHoverProjection(ui, hoverTarget) {
        // Desktop canvas hover cards render protection info & quick-set buttons natively inside the animated card;
        // keep DOM projection overlay hidden cleanly to avoid frame lag / pop-in flicker.
        if (ui && typeof ui._hideLineHoverProjection === 'function') {
            ui._hideLineHoverProjection();
        }
        return false;
    }

    function positionHoverProjectionInCard(ui, el) {
        if (el) el.style.display = 'none';
        return false;
    }

    function detectBadgeHit(ui, adapter, localX, localY, opts = null) {
        if (!adapter) return { inPill: false, inQty: false, inAction: false, inChip: false, inSlot: false };
        if (Number.isFinite(adapter._tvGroupOpacity) && adapter._tvGroupOpacity <= 0.01) return { inPill: false, inQty: false, inAction: false, inChip: false, inSlot: false };
        const m = ui._getLineCanvasHitMetrics(adapter);
        if (!m || !m.cache) return { inPill: false, inQty: false, inAction: false, inChip: false, inSlot: false };
        const c = m.cache;
        const padX = (opts && Number.isFinite(opts.padX)) ? opts.padX : 0;
        const padY = (opts && Number.isFinite(opts.padY)) ? opts.padY : 1;
        if (!Number.isFinite(c.top) || !Number.isFinite(c.bottom) || localY < c.top - padY || localY > c.bottom + padY) {
            return { inPill: false, inQty: false, inAction: false, inChip: false, inSlot: false };
        }
        const inPill = Number.isFinite(c.left) && Number.isFinite(c.right) && localX >= c.left - padX && localX <= c.right + padX;
        const qtyLeft = Number.isFinite(c._uiQtyLeft) ? c._uiQtyLeft : c.left;
        const inQty = Number.isFinite(c._uiQtyRight)
            ? (localX >= qtyLeft && localX < c._uiQtyRight)
            : (Number.isFinite(c.bodyRight) && Number.isFinite(c.quantityRight) && localX >= c.bodyRight && localX < c.quantityRight);
        const inRev = Number.isFinite(c._uiRevLeft) && Number.isFinite(c._uiRevRight) && localX >= c._uiRevLeft && localX <= c._uiRevRight;
        const inClose = Number.isFinite(c._uiCloseLeft) && Number.isFinite(c._uiCloseRight) && localX >= c._uiCloseLeft && localX <= c._uiCloseRight;
        const inChip = Array.isArray(c._uiChipHits) && c._uiChipHits.some((ch) => ch && Number.isFinite(ch.x1) && Number.isFinite(ch.x2) && localX >= ch.x1 - 1 && localX <= ch.x2 + 1);
        const inSlot = Number.isFinite(c._uiSlotLeft) && Number.isFinite(c._uiSlotRight) && localX >= c._uiSlotLeft && localX <= c._uiSlotRight;
        return { inPill, inQty, inAction: Boolean(inRev || inClose || inChip), inChip, inSlot };
    }

    function findQtyTargetAtPoint(ui, localX, localY) {
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function') return null;
        for (const [, data] of ui._getAllChartGroupEntries()) {
            if (!data || data.destroyed) continue;
            const entryAdapter = data.posLine || data.line;
            const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
            if (!posLike) continue;
            if (detectBadgeHit(ui, data.tpLine, localX, localY).inQty) return { kind: 'tp', data, pos: posLike, lineObj: data.tpLine };
            if (detectBadgeHit(ui, data.slLine, localX, localY).inQty) return { kind: 'sl', data, pos: posLike, lineObj: data.slLine };
            if (detectBadgeHit(ui, data.dynSlLine, localX, localY).inQty) return { kind: 'dyn', data, pos: posLike, lineObj: data.dynSlLine };
            if (detectBadgeHit(ui, entryAdapter, localX, localY).inQty) return { kind: 'pos', data, pos: posLike, lineObj: entryAdapter };
        }
        return null;
    }

    function toggleQtyProjectionOnClick(ui, e) {
        try {
            if (!ui || !e || !e.target || typeof e.target.getBoundingClientRect !== 'function') return false;
            const rect = e.target.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;
            const hit = findQtyTargetAtPoint(ui, localX, localY);
            if (!hit || !hit.pos) return false;
            if (ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(hit.pos.ticket)) return false;
            const hitKey = `${hit.kind}:${hit.pos.ticket}`;
            const curPinnedKey = ui._hoverProjPinnedTarget && ui._hoverProjPinnedTarget.pos
                ? `${ui._hoverProjPinnedTarget.kind}:${ui._hoverProjPinnedTarget.pos.ticket}`
                : '';
            const projEl = document.getElementById('tv-line-hover-projection');
            if (curPinnedKey === hitKey && projEl && projEl.style.display !== 'none') {
                ui._hoverProjPinnedTarget = null;
                ui._hoveredLineTarget = null;
                if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            hideMobileOrderHud(ui);
                return true;
            }
            ui._hoverProjPinnedTarget = hit;
            ui._hoveredLineTarget = hit;
            if (typeof ui._renderLineHoverProjection === 'function') ui._renderLineHoverProjection(hit);
            return true;
        } catch (_) {
            return false;
        }
    }

    function _clearTouchHoldTimer(sess) {
        if (sess && sess.holdTimer) {
            clearTimeout(sess.holdTimer);
            sess.holdTimer = null;
        }
    }

    function _hideConfirmBarDuringTouchDrag(ui) {
        try {
            if (typeof ui._stopConfirmAnchorTracker === 'function') ui._stopConfirmAnchorTracker();
            const bar = document.getElementById('tv-target-confirm-bar');
            const actionsEl = document.getElementById('tv-target-confirm-actions');
            if (actionsEl && actionsEl.style.display !== 'none') actionsEl.style.display = 'none';
            if (bar && bar.style.display !== 'none') {
                if (document.activeElement && bar.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
                bar.style.display = 'none';
            }
            if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            hideMobileOrderHud(ui);
        } catch (_) {}
    }

    function _findTouchDragCandidate(ui, canvas, localX, localY) {
        const entries = typeof ui._getAllChartGroupEntries === 'function' ? [...ui._getAllChartGroupEntries()] : [];
        if (entries.length === 0) return null;

        const priTicket = ui._hoveredOrderTicket != null
            ? String(ui._hoveredOrderTicket)
            : (ui._pendingTargetConfirm && ui._pendingTargetConfirm.ticket != null
                ? String(ui._pendingTargetConfirm.ticket)
                : (ui._focusedOrderTicket != null ? String(ui._focusedOrderTicket) : ''));

        entries.sort((a, b) => {
            const aPri = (priTicket && String(a[0]) === priTicket) ? 0 : (String(a[0]) === '__DRAFT__' ? 1 : 2);
            const bPri = (priTicket && String(b[0]) === priTicket) ? 0 : (String(b[0]) === '__DRAFT__' ? 1 : 2);
            return aPri - bPri;
        });

        const getPaneState = () => {
            try {
                const chart = window.tvWidget
                    ? (window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart())
                    : null;
                const pws = _getChartPaneWidgets(chart);
                if (pws.length > 0) {
                    const matched = pws.find((pw) => (typeof pw.hasCanvas === 'function' && pw.hasCanvas(canvas))
                        || pw._canvas === canvas || (typeof pw.canvas === 'function' && pw.canvas() === canvas));
                    return matched ? matched._state : null;
                }
            } catch (_) {}
            return null;
        };
        const targetPane = getPaneState();
        if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode()) {
            return null;
        }
        if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool()) {
            return null;
        }

        const itemList = [];
        for (const [ticket, data] of entries) {
            if (!data || data.destroyed) continue;
            const entryAdapter = data.posLine || data.line;
            const defs = [
                { adapter: data.tpLine, kind: 'tp' },
                { adapter: data.slLine, kind: 'sl' },
                { adapter: data.dynSlLine, kind: 'dyn_sl' },
                { adapter: entryAdapter, kind: data.pos ? 'pos' : 'entry' },
            ];
            for (const def of defs) {
                if (!def.adapter) continue;
                if (Number.isFinite(def.adapter._tvGroupOpacity) && def.adapter._tvGroupOpacity <= 0.01) continue;
                const m = typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(def.adapter) : null;
                if (!m || !m.cache) continue;
                if (targetPane && m.pane && targetPane !== m.pane) continue;
                const c = m.cache;
                if (!Number.isFinite(c.top) || !Number.isFinite(c.bottom) || !Number.isFinite(c.left) || !Number.isFinite(c.right)) continue;
                const hasCloseBounds = Number.isFinite(c._uiCloseLeft) && Number.isFinite(c._uiCloseRight);
                const closeBtnLeft = c._uiHasClose
                    ? (hasCloseBounds ? c._uiCloseLeft : (Number.isFinite(c.reverseButtonRight) ? c.reverseButtonRight : (c.right - 22)))
                    : null;
                const closeBtnRight = c._uiHasClose
                    ? (hasCloseBounds ? c._uiCloseRight : c.right)
                    : null;
                // Never hijack taps/drags inside the Close/Cancel Trash button when visible
                if (closeBtnLeft != null && localY >= c.top - 8 && localY <= c.bottom + 8 && localX >= closeBtnLeft - 2 && localX <= closeBtnRight + 4) {
                    return null;
                }
                itemList.push({ ticket, data, kind: def.kind, adapter: def.adapter, m, c, closeBtnLeft, closeBtnRight, hasCloseBounds });
            }
        }

        const pinnedTick = ui._hoveredOrderTicket ?? ui._touchPinnedTicket ?? null;
        const isTicketPinned = (t) => Boolean(ui._touchHoverPinned && pinnedTick != null && String(t) === String(pinnedTick));

        // Pass 1: Touch inside/near pill card (immediate vertical drag)
        for (const it of itemList) {
            const { c, closeBtnLeft, hasCloseBounds } = it;
            const maxX = (!hasCloseBounds && Number.isFinite(closeBtnLeft)) ? (closeBtnLeft - 2) : (c.right + 6);
            if (localY >= c.top - 12 && localY <= c.bottom + 12 && localX >= c.left - 18 && localX <= maxX) {
                return { ...it, immediate: true };
            }
        }

        // Pass 2: Touch anywhere along horizontal line body (immediate if user already tapped to pin; else 240ms hold so chart pan stays free)
        let bestLine = null;
        let bestDist = 16;
        for (const it of itemList) {
            const d = Math.abs(localY - it.m.y);
            const tol = isTicketPinned(it.ticket) ? 22 : bestDist;
            if (d <= tol && (!bestLine || d < bestDist)) {
                bestDist = d;
                bestLine = it;
            }
        }
        return bestLine ? { ...bestLine, immediate: isTicketPinned(bestLine.ticket) } : null;
    }

    function _activateTouchDragSession(ui, sess, iframeDoc) {
        if (!sess || sess.activated) return;
        _clearTouchHoldTimer(sess);
        sess.activated = true;
        ui._touchTapCandidate = null;
        if (ui._pendingLineClick) ui._pendingLineClick = null;

        if (sess.kind === 'pos' && ui._posDragSession) {
            ui._posDragSession.activated = true;
        }
        ui._isDraggingTargetLine = true;
        ui._draggingTargetTicket = sess.ticket;
        if (sess.kind === 'entry' && sess.data) {
            sess.data._isEntryDragging = true;
            if (!(sess.data._dragStartPrice > 0) && sess.data.ord) {
                sess.data._dragStartPrice = Number(sess.data.ord.price || sess.prevEntryPrice || 0);
            }
            ui._activeEntryDragRef = { data: sess.data, ord: sess.data.ord, line: sess.adapter };
        }
        if (typeof ui._stopConfirmAnchorTracker === 'function') ui._stopConfirmAnchorTracker();
        if (ui.nativeLines && ui.nativeLines.size > 1 && sess.data && sess.data.pos && String(ui._focusedOrderTicket) !== String(sess.data.pos.ticket)) {
            ui._focusedOrderTicket = sess.data.pos.ticket;
            if (typeof ui._syncFocusedOrderVisualsOnly === 'function') ui._syncFocusedOrderVisualsOnly();
        }
        _hideConfirmBarDuringTouchDrag(ui);
        hideMobileOrderHud(ui);
        if (typeof ui._refreshOrderGroupHighlight === 'function') ui._refreshOrderGroupHighlight(iframeDoc);
        _traceOrder('touch', `touch_drag_activate #${sess.ticket} (${sess.kind})`, { ticket: sess.ticket, kind: sess.kind });
    }

    function shouldBlockTouchScroll(ui) {
        return Boolean(ui && (
            (ui._touchDragSession && (ui._touchDragSession.activated || ui._touchDragSession.armedByHold))
            || (ui._posDragSession && ui._posDragSession.activated)
        ));
    }

    function handleTouchDragStart(ui, e, iframeDoc) {
        try {
            if (!ui || !e || e.pointerType !== 'touch' || e.isPrimary === false) return false;
            if (!e.target || (typeof ui._isMainChartCanvasTarget === 'function' && !ui._isMainChartCanvasTarget(e.target))) return false;
            if (window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool(e)) {
                return false;
            }
            if (ui._touchDragSession) {
                _clearTouchHoldTimer(ui._touchDragSession);
                ui._touchDragSession = null;
            }

            const rect = e.target.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;
            ui._lastChartLocalX = localX;
            ui._lastChartLocalY = localY;
            const _ifElMv0 = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
            const _ifRMv0 = _ifElMv0 && _ifElMv0.getBoundingClientRect ? _ifElMv0.getBoundingClientRect() : { left: 0, top: 0 };
            const _vpMvX0 = Number.isFinite(e.clientX) ? (_ifRMv0.left + e.clientX) : NaN;
            const _vpMvY0 = Number.isFinite(e.clientY) ? (_ifRMv0.top + e.clientY) : NaN;
            if (Number.isFinite(_vpMvX0) && Number.isFinite(_vpMvY0)) {
                ui._lastParentMouse = { clientX: _vpMvX0, clientY: _vpMvY0, at: Date.now() };
                if (isPointInHybridHoverZone(ui, _vpMvX0, _vpMvY0)) {
                    if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                    if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                    if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                    if (ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
                    return;
                }
            }
            if (!Number.isFinite(localX) || !Number.isFinite(localY)) return false;

            const hit = _findTouchDragCandidate(ui, e.target, localX, localY);
            if (!hit) return false;

            const sess = {
                pointerId: e.pointerId,
                canvas: e.target,
                ticket: hit.ticket,
                data: hit.data,
                kind: hit.kind,
                adapter: hit.adapter,
                immediate: hit.immediate,
                armedByHold: hit.immediate,
                activated: false,
                startClientX: e.clientX,
                startClientY: e.clientY,
                latestPrice: 0,
                prevEntryPrice: hit.kind === 'entry' && hit.data && hit.data.ord ? Number(hit.data.ord.price || 0) : 0,
                hadOpenConfirm: Boolean(ui._pendingTargetConfirm),
                holdTimer: null,
            };

            if (hit.kind === 'pos' && hit.data && hit.data.pos && typeof ui._getEffectiveTargetPrice === 'function') {
                ui._posDragSession = {
                    data: hit.data,
                    pos: hit.data.pos,
                    canvas: e.target,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startTargetTp: ui._getEffectiveTargetPrice(hit.data.pos, 'tp'),
                    startTargetSl: ui._getEffectiveTargetPrice(hit.data.pos, 'sl'),
                    activeTargetType: null,
                    activated: false,
                    latestPrice: 0,
                };
            }

            if (!hit.immediate) {
                sess.holdTimer = setTimeout(() => {
                    if (ui._touchDragSession !== sess) return;
                    sess.armedByHold = true;
                    _activateTouchDragSession(ui, sess, iframeDoc);
                    try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
                }, 240);
            }

            ui._touchDragSession = sess;
            _traceOrder('touch', `touch_drag_start #${hit.ticket} (${hit.kind}, immediate=${Boolean(hit.immediate)})`, {
                ticket: hit.ticket,
                kind: hit.kind,
                immediate: Boolean(hit.immediate),
                hasPosDragSession: Boolean(ui._posDragSession)
            });
            return true;
        } catch (_) {
            return false;
        }
    }

    function handleTouchDragMove(ui, e, iframeDoc) {
        const sess = ui && ui._touchDragSession;
        if (!sess || !e || e.pointerId !== sess.pointerId) return false;
        if (!sess.data || sess.data.destroyed) {
            _clearTouchHoldTimer(sess);
            ui._touchDragSession = null;
            return false;
        }

        const dx = Math.abs(e.clientX - sess.startClientX);
        const dy = Math.abs(e.clientY - sess.startClientY);

        if (!sess.armedByHold) {
            // Finger moved before long-press armed on bare line -> yield to normal TradingView pan/scroll
            if (Math.hypot(dx, dy) > 8) {
                _clearTouchHoldTimer(sess);
                ui._touchDragSession = null;
                if (sess.kind === 'pos') ui._posDragSession = null;
            }
            return false;
        }

        if (!sess.activated) {
            if (dy < 6 && dx < 6) return false;
            if (dx > dy * 1.4 && dy < 10) {
                // Predominantly horizontal pan when starting on edge
                ui._touchDragSession = null;
                if (sess.kind === 'pos') ui._posDragSession = null;
                return false;
            }
            _activateTouchDragSession(ui, sess, iframeDoc);
        }

        try {
            e.preventDefault();
            e.stopPropagation();
        } catch (_) {}

        if (sess.kind === 'pos' && ui._posDragSession) {
            if (typeof ui._onPosLineDragMove === 'function') {
                ui._onPosLineDragMove(e, iframeDoc);
            }
            return true;
        }

        const rect = sess.canvas.getBoundingClientRect();
        const localY = e.clientY - rect.top;
        if (Number.isFinite(e.clientY)) window._lastPointerClientY = e.clientY;
        const rawPrice = typeof ui._coordinateToChartPrice === 'function' ? ui._coordinateToChartPrice(sess.adapter, localY) : 0;
        if (!(rawPrice > 0)) return true;

        const subj = sess.data.pos || sess.data.ord;
        const sym = (subj && subj.symbol) || ui.currentSymbol;
        const rounded = typeof ui._roundTargetPrice === 'function' ? ui._roundTargetPrice(rawPrice, sym) : rawPrice;
        if (!(rounded > 0)) return true;

        sess.latestPrice = rounded;
        try { sess.adapter.setPrice(rounded); } catch (_) {}

        if (sess.kind === 'entry') {
            if (typeof sess.data._syncEntryDragMove === 'function') {
                sess.data._syncEntryDragMove(false);
            }
        } else if (sess.data.pos) {
            if (typeof ui._onTargetLineMoving === 'function') {
                ui._onTargetLineMoving(sess.data, sess.data.pos, sess.kind, sess.adapter);
            }
        } else if (sess.data.ord) {
            if (sess.kind === 'dyn_sl' && typeof ui._onTargetLineMoving === 'function') {
                ui._onTargetLineMoving(sess.data, ui._asPositionLikeForOrd(sess.data.ord), 'dyn_sl', sess.adapter);
            } else if (typeof ui._onPendingTargetLineMoving === 'function') {
                ui._onPendingTargetLineMoving(sess.data, sess.data.ord, sess.kind === 'tp' ? 'tp' : 'sl', sess.adapter);
            }
        }
        return true;
    }

    function handleTouchDragEnd(ui, e, iframeDoc, { cancelled = false } = {}) {
        const sess = ui && ui._touchDragSession;
        if (!sess || (e && e.pointerId != null && e.pointerId !== sess.pointerId)) return false;
        _clearTouchHoldTimer(sess);
        ui._touchDragSession = null;
        stopDragPriceRange(ui);

        if (!sess.activated) {
            if (sess.kind === 'pos') ui._posDragSession = null;
            return false;
        }

        if (e) {
            try {
                e.preventDefault();
                e.stopPropagation();
            } catch (_) {}
        }

        if (sess.kind === 'pos' && ui._posDragSession) {
            if (cancelled) {
                if (typeof ui._onPosLineDragEnd === 'function') ui._onPosLineDragEnd(null, iframeDoc);
            } else if (typeof ui._onPosLineDragEnd === 'function') {
                ui._onPosLineDragEnd(e, iframeDoc);
            }
            if (!ui._pendingTargetConfirm && sess.hadOpenConfirm) {
                // no-op
            } else if (ui._pendingTargetConfirm) {
                ui._renderTargetConfirmBar({ skipFocus: true });
            }
            return true;
        }

        ui._isDraggingTargetLine = false;
        ui._draggingTargetTicket = null;
        _traceOrder('touch', `touch_drag_end #${sess.ticket} (${sess.kind} -> ${cancelled ? 'cancelled' : (sess.latestPrice || 0)})`, {
            ticket: sess.ticket,
            kind: sess.kind,
            cancelled: Boolean(cancelled),
            latestPrice: sess.latestPrice || 0
        });
        let delegatedAsyncCommit = false;

        if (!cancelled && sess.latestPrice > 0 && sess.data && !sess.data.destroyed) {
            if (sess.kind === 'entry') {
                delegatedAsyncCommit = true;
                const origPrev = Number(sess.data._dragStartPrice || sess.prevEntryPrice || (sess.data.ord && sess.data.ord.price) || 0);
                if (typeof sess.data._commitEntryDragMove === 'function') {
                    sess.data._commitEntryDragMove(sess.latestPrice, origPrev);
                } else {
                    sess.data._isEntryDragging = false;
                }
            } else if (sess.data.pos) {
                const curPos = sess.data.pos;
                if (sess.kind === 'dyn_sl') {
                    if (typeof ui._queueDynSlConfirm === 'function') ui._queueDynSlConfirm(sess.data, curPos, sess.latestPrice, sess.adapter);
                } else {
                    const patch = sess.kind === 'tp' ? { tp: sess.latestPrice } : { sl: sess.latestPrice };
                    if (typeof ui._queueTargetConfirm === 'function') ui._queueTargetConfirm(sess.data, curPos, patch, sess.adapter);
                }
            } else if (sess.data.ord) {
                const curOrd = sess.data.ord;
                if (sess.kind === 'dyn_sl') {
                    if (typeof ui._queueDynSlConfirm === 'function') ui._queueDynSlConfirm(sess.data, ui._asPositionLikeForOrd(curOrd), sess.latestPrice, sess.adapter);
                } else {
                    const patch = sess.kind === 'tp' ? { tp: sess.latestPrice } : { sl: sess.latestPrice };
                    if (typeof ui._queuePendingTargetConfirm === 'function') ui._queuePendingTargetConfirm(sess.data, curOrd, patch, sess.adapter);
                }
            }
            if (!delegatedAsyncCommit && typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
        } else {
            if (sess.data) sess.data._isEntryDragging = false;
            if (typeof ui._refreshOrderGroupHighlight === 'function') ui._refreshOrderGroupHighlight(iframeDoc);
        }

        if (ui._pendingTargetConfirm) {
            ui._renderTargetConfirmBar({ skipFocus: true });
        } else if (ui._touchHoverPinned) {
            syncMobileOrderHud(ui);
        }
        return true;
    }

    function onChartHoverForGroup(ui, e, iframeDoc) {
        if (!ui || !e || ui._tvRailForwardingMove) return;
        if ((ui._posDragSession && ui._posDragSession.activated) || ui._isDraggingTargetLine) {
            if (ui._hoverMoveRaf && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(ui._hoverMoveRaf);
                ui._hoverMoveRaf = null;
            }
            ui._clearOrderHoverDwell();
            ui._hideLineHoverProjection();
            return;
        }
        const snapEv = {
            target: e.target,
            clientX: e.clientX,
            clientY: e.clientY,
            type: e.type,
        };
        ui._hoverPendingEv = snapEv;
        ui._hoverPendingDoc = iframeDoc;
        if (typeof requestAnimationFrame === 'function') {
            if (ui._hoverMoveRaf) return;
            ui._hoverMoveRaf = requestAnimationFrame(() => {
                ui._hoverMoveRaf = null;
                const ev = ui._hoverPendingEv;
                const doc = ui._hoverPendingDoc;
                ui._hoverPendingEv = null;
                if (ev) _processChartHoverForGroup(ui, ev, doc);
            });
            return;
        }
        _processChartHoverForGroup(ui, snapEv, iframeDoc);
    }

    function _processChartHoverForGroup(ui, e, iframeDoc) {
        try {
            if (!ui || !e || (ui._posDragSession && ui._posDragSession.activated) || ui._isDraggingTargetLine) {
                if (ui) {
                    ui._clearOrderHoverDwell();
                    ui._hideLineHoverProjection();
                }
                return;
            }
            ui._lastParentMouse = null;
            if (window.TVDraftOrderModes && ((typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                || (typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool(e)))) {
                ui._hoveredOrderTicket = null;
                ui._hoveredClusterKey = null;
                ui._clearOrderHoverDwell();
                ui._hideLineHoverProjection();
                hideDesktopClusterPicker(ui);
                hideCrosshairQuickRail(ui);
                return;
            }
            const autoClosePend = isAutoCancelCloseConfirm(ui);
            if (ui._pendingTargetConfirm && !autoClosePend) {
                ui._clearOrderHoverDwell();
                hideDesktopClusterPicker(ui);
                hideCrosshairQuickRail(ui);
                return;
            }
            const hasAnyOrders = Boolean((ui.nativeLines && ui.nativeLines.size > 0) || (ui.nativeOrderLines && ui.nativeOrderLines.size > 0));
            if (!hasAnyOrders || !ui._isMainChartCanvasTarget(e.target)) {
                if (!hasAnyOrders && e.type === 'mousemove' && ui._isMainChartCanvasTarget(e.target)) {
                    syncCrosshairQuickRail(ui, e, iframeDoc, e.target);
                    return;
                }
                const overFloating = Boolean(e.target && e.target.closest && e.target.closest('#tv-target-confirm-bar, #tv-target-confirm-actions, #tv-line-hover-projection, #tv-cluster-picker, #tv-hybrid-merge-popover, #tv-cp-close-menu, #tv-cluster-side-rail, #tv-expanded-cluster-bar, #tv-crosshair-quick-rail'));
                if (overFloating) {
                    clearCloseAutoCancel(ui);
                    if (ui._clusterHoverExitTimer) {
                        clearTimeout(ui._clusterHoverExitTimer);
                        ui._clusterHoverExitTimer = null;
                    }
                    if (ui._hybridHoverExitTimer) {
                        clearTimeout(ui._hybridHoverExitTimer);
                        ui._hybridHoverExitTimer = null;
                    }
                    return;
                }
                const autoClose = autoClosePend;
                if (ui._pendingTargetConfirm && !autoClose) {
                    return;
                }
                try {
                    const cv0 = (typeof ui._getMainChartPaneCanvas === 'function')
                        ? ui._getMainChartPaneCanvas(iframeDoc)
                        : (iframeDoc ? iframeDoc.querySelector('canvas') : null);
                    const r0 = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
                    const rightAllow = (ui._hoverScaleState && ui._hoverScaleState.isExpanded) ? 90 : 0;
                    const corrTicket = autoClose ? ui._pendingTargetConfirm.ticket : ui._hoveredOrderTicket;
                    if (corrTicket != null && r0 && e.clientX >= r0.left && e.clientX <= r0.right + rightAllow && e.clientY >= r0.top && e.clientY <= r0.bottom && isInOrderCorridor(ui, corrTicket, e.clientX - r0.left, e.clientY - r0.top)) {
                        clearCloseAutoCancel(ui);
                        ui._clearOrderHoverExit();
                        if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                        return;
                    }
                } catch (_) {}
                const ifElLeave = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
                const ifRLeave = ifElLeave && ifElLeave.getBoundingClientRect ? ifElLeave.getBoundingClientRect() : { left: 0, top: 0 };
                const vpLeaveX = Number.isFinite(e.clientX) ? (ifRLeave.left + e.clientX) : NaN;
                const vpLeaveY = Number.isFinite(e.clientY) ? (ifRLeave.top + e.clientY) : NaN;
                if (isPointInHybridHoverZone(ui, vpLeaveX, vpLeaveY) || shouldKeepHoverAlive(ui)) {
                    if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                    if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                    if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                    return;
                }
                if (ui._hoveredClusterKey != null && (ui._isPointerInClusterPicker || isPointInClusterHoverZone(ui, vpLeaveX, vpLeaveY) || shouldKeepHoverAlive(ui))) {
                    if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                    return;
                }
                if (ui._hoveredClusterKey != null && !ui._isPointerInClusterPicker && !ui._clusterHoverExitTimer) {
                    ui._clusterHoverExitTimer = setTimeout(() => {
                        ui._clusterHoverExitTimer = null;
                        if (ui._isPointerInClusterPicker || shouldKeepHoverAlive(ui)) return;
                        hideDesktopClusterPicker(ui);
                    }, 280);
                }
                if (autoClose) {
                    scheduleCloseAutoCancel(ui, 180);
                }
                const railElLeave = typeof document !== 'undefined' ? document.getElementById('tv-crosshair-quick-rail') : null;
                if (!(railElLeave && (ui._isPointerInCrosshairRail || (railElLeave.matches && railElLeave.matches(':hover'))))) {
                    hideCrosshairQuickRail(ui);
                }
                ui._clearOrderHoverDwell();
                ui._clearOrderHoverExit();
                ui._activeClusterSelection = null;
                hideClusterSideRail(ui);
                ui._hoveredLineTarget = null;
                ui._hideLineHoverProjection();
                ui._applyChartHoverState(null, null, iframeDoc);
                return;
            }
            const rect = e.target.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;
            ui._lastChartLocalX = localX;
            ui._lastChartLocalY = localY;
            const _ifElMv0 = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
            const _ifRMv0 = _ifElMv0 && _ifElMv0.getBoundingClientRect ? _ifElMv0.getBoundingClientRect() : { left: 0, top: 0 };
            const _vpMvX0 = Number.isFinite(e.clientX) ? (_ifRMv0.left + e.clientX) : NaN;
            const _vpMvY0 = Number.isFinite(e.clientY) ? (_ifRMv0.top + e.clientY) : NaN;
            if (Number.isFinite(_vpMvX0) && Number.isFinite(_vpMvY0)) {
                ui._lastParentMouse = { clientX: _vpMvX0, clientY: _vpMvY0, at: Date.now() };
                if (isPointInHybridHoverZone(ui, _vpMvX0, _vpMvY0)) {
                    if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                    if (ui._clusterHoverExitTimer) { clearTimeout(ui._clusterHoverExitTimer); ui._clusterHoverExitTimer = null; }
                    if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                    if (ui._poolCloseHoverTimer) { clearTimeout(ui._poolCloseHoverTimer); ui._poolCloseHoverTimer = null; }
                    return;
                }
            }
            let foundTicket = null;
            let foundAdapter = null;
            let hoverSource = null;
            let hoveredQtyTarget = null;
            let foundStealthTarget = null;
            let foundCluster = null;
            let foundClusterAdapter = null;

            const activeHoverTicket = ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : null;
            const hoverEntries = activeHoverTicket != null
                ? ui._getAllChartGroupEntries().filter(([t, d]) => {
                    const pl = d && (d.pos || (d.ord ? ui._asPositionLikeForOrd(d.ord) : null));
                    const draft = Boolean(pl && (pl.isDraft || String(pl.ticket) === '__DRAFT__'));
                    return String(t) === activeHoverTicket || draft;
                })
                : ui._getAllChartGroupEntries();

            const pass1Entries = [...hoverEntries];
            if (activeHoverTicket != null) {
                pass1Entries.sort((a, b) => (String(a[0]) === activeHoverTicket ? -1 : (String(b[0]) === activeHoverTicket ? 1 : 0)));
            }
            for (const [ticket, data] of pass1Entries) {
                if (!data || data.destroyed) continue;
                const entryAdapter = data.posLine || data.line;
                const isHiddenAd = (ad) => Boolean(ad && (ad._tvClusterHiddenPeer || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)));
                const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
                const curActiveAd = ui._hoveredLineAdapter;
                const hitFor = (ad) => isHiddenAd(ad)
                    ? { inPill: false, inQty: false, inAction: false, inChip: false, inSlot: false }
                    : detectBadgeHit(ui, ad, localX, localY, ad && ad === curActiveAd ? { padX: 3, padY: 1 } : null);
                const tpHit = hitFor(data.tpLine);
                const slHit = hitFor(data.slLine);
                const dynSlHit = hitFor(data.dynSlLine);
                const posHit = hitFor(entryAdapter);
                const tpArmHit = detectBadgeHit(ui, data.tpArmLine, localX, localY);
                const slArmHit = detectBadgeHit(ui, data.slArmLine, localX, localY);

                // Respect top visible card first when sibling cards overlap (hovered active card stays on top)
                const roleList = [
                    { ad: data.dynSlLine, hit: dynSlHit, kind: 'dyn' },
                    { ad: data.slLine, hit: slHit, kind: 'sl' },
                    { ad: data.tpLine, hit: tpHit, kind: 'tp' },
                    { ad: entryAdapter, hit: posHit, kind: 'main' },
                ];
                if (curActiveAd) {
                    roleList.sort((a, b) => (a.ad === curActiveAd ? -1 : (b.ad === curActiveAd ? 1 : 0)));
                }
                const directTop = roleList.find(r => r.ad && r.hit && r.hit.inPill) || null;
                const armHitAd = tpArmHit.inPill ? data.tpArmLine : (slArmHit.inPill ? data.slArmLine : null);
                const hitClAd = directTop ? directTop.ad : null;
                const candCluster = (hitClAd && ui._tvClusterByAdapter) ? ui._tvClusterByAdapter.get(hitClAd) : null;
                const hitCluster = (candCluster && (activeHoverTicket == null || (candCluster.hasMixedRoles && String(candCluster.leaderTicket) === String(activeHoverTicket))))
                    ? candCluster
                    : null;
                if (hitCluster && String(hitCluster.leaderTicket) === String(ticket)) {
                    foundCluster = hitCluster;
                    foundClusterAdapter = hitClAd;
                    break;
                }

                if (directTop || armHitAd) {
                    foundTicket = ticket;
                    hoverSource = 'pill';
                    foundAdapter = directTop ? directTop.ad : armHitAd;
                }
                if (!foundStealthTarget && posLike) {
                    if ((directTop && directTop.kind === 'tp') || tpArmHit.inPill) {
                        if (ui._resolveStealthTriggerLineInfo(posLike, 'tp')) foundStealthTarget = { ticket, field: 'tp' };
                    } else if ((directTop && (directTop.kind === 'sl' || directTop.kind === 'dyn')) || slArmHit.inPill) {
                        if (ui._resolveStealthTriggerLineInfo(posLike, 'sl')) foundStealthTarget = { ticket, field: 'sl' };
                    }
                }
                if (tpHit.inAction || slHit.inAction || dynSlHit.inAction || posHit.inAction) {
                    if (e && e.target && e.target.style) e.target.style.cursor = 'pointer';
                } else if (e && e.target && e.target.style && e.target.style.cursor === 'pointer') {
                    e.target.style.cursor = '';
                }
                if (directTop && !directTop.hit.inAction && posLike) {
                    if (directTop.kind === 'main') {
                        const isOrdCard = Boolean(data.isPendingOrderData && data.ord && !(ui._isDraftGroupEntry && ui._isDraftGroupEntry(data)));
                        hoveredQtyTarget = { kind: (isOrdCard && !directTop.hit.inQty) ? 'ord_hover' : 'pos', data, pos: posLike, lineObj: directTop.ad };
                    } else {
                        hoveredQtyTarget = { kind: directTop.kind, data, pos: posLike, lineObj: directTop.ad };
                    }
                    break;
                }
                const _curHoverTgt = ui._hoveredLineTarget;
                if (directTop && directTop.hit.inAction && _curHoverTgt && _curHoverTgt.pos && String(_curHoverTgt.pos.ticket) === String(ticket)) {
                    hoveredQtyTarget = _curHoverTgt;
                    break;
                }
                if (foundTicket !== null) break;
            }

            let foundCandleAnchorRect = null;
            const execHit = findExecMarkerAtPoint(ui, localX, localY);
            if (execHit && !hoveredQtyTarget) {
                const cBundle = _buildCandleOrdersBundle(ui, execHit);
                if (cBundle && cBundle.members.length > 0) {
                    foundCluster = cBundle;
                    foundClusterAdapter = execHit.adapter || cBundle.leaderAdapter || null;
                    foundTicket = null;
                    foundAdapter = null;
                    ui._hoverFromExecMarker = true;
                    const canvasNow = typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(iframeDoc) : null;
                    const cvR = canvasNow && canvasNow.getBoundingClientRect ? canvasNow.getBoundingClientRect() : null;
                    const iframeElNow = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                    const ifR = iframeElNow && iframeElNow.getBoundingClientRect ? iframeElNow.getBoundingClientRect() : { left: 0, top: 0 };
                    if (cvR) {
                        const ab = execHit.anchorBounds;
                        const lL = ab ? ab.localLeft : (execHit.x - 16);
                        const lR = ab ? ab.localRight : (execHit.x + 16);
                        const lT = ab ? ab.localTop : (execHit.y - 14);
                        const lB = ab ? ab.localBottom : (execHit.y + 14);
                        foundCandleAnchorRect = {
                            left: ifR.left + cvR.left + lL,
                            right: ifR.left + cvR.left + lR,
                            top: ifR.top + cvR.top + lT,
                            bottom: ifR.top + cvR.top + lB,
                            localLeft: lL,
                            localRight: lR,
                            localTop: lT,
                            localBottom: lB
                        };
                    }
                }
            } else if (!execHit) {
                ui._hoverFromExecMarker = false;
            }

            const pkCur = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            const pkCurVisible = Boolean(pkCur && pkCur.style.display !== 'none');
            if (pkCurVisible && ui._hoveredClusterKey != null && (foundCluster == null || String(foundCluster.key) !== String(ui._hoveredClusterKey))) {
                const ifElMv = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
                const ifRMv = ifElMv && ifElMv.getBoundingClientRect ? ifElMv.getBoundingClientRect() : { left: 0, top: 0 };
                const vpMvX = ifRMv.left + e.clientX;
                const vpMvY = ifRMv.top + e.clientY;
                if (ui._isPointerInClusterPicker || isPointInClusterHoverZone(ui, vpMvX, vpMvY)) {
                    if (ui._clusterHoverDwellTimer) {
                        clearTimeout(ui._clusterHoverDwellTimer);
                        ui._clusterHoverDwellTimer = null;
                    }
                    if (ui._clusterHoverExitTimer) {
                        clearTimeout(ui._clusterHoverExitTimer);
                        ui._clusterHoverExitTimer = null;
                    }
                    return;
                }
            }

            const hmBlock = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
            const hmPinOpen = Boolean(hmBlock && hmBlock.style.display !== 'none' && (hmBlock._tvExplicitOpen || ui._isPointerInHybridMergePopover));
            if (foundCluster && !hmPinOpen && !ui._pendingTargetConfirm && !ui._isDraggingTargetLine && !(ui._posDragSession && ui._posDragSession.activated)) {
                ui._hoverFromDock = false;
                ui._clearOrderHoverDwell();
                ui._clearOrderHoverExit();
                ui._hideLineHoverProjection();
                ui._hoveredLineTarget = null;
                if (ui._clusterHoverExitTimer) {
                    clearTimeout(ui._clusterHoverExitTimer);
                    ui._clusterHoverExitTimer = null;
                }
                if (ui._hoveredClusterKey === foundCluster.key) {
                    if (!pkCurVisible) {
                        renderDesktopClusterPicker(ui, foundCluster, foundClusterAdapter, iframeDoc, null, foundCandleAnchorRect);
                    }
                    return;
                }
                if (!ui._clusterHoverDwellTimer) {
                    const snapCluster = foundCluster;
                    const snapAd = foundClusterAdapter;
                    const snapRect = foundCandleAnchorRect;
                    ui._clusterHoverDwellTimer = setTimeout(() => {
                        ui._clusterHoverDwellTimer = null;
                        const hmNow = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
                        if (hmNow && hmNow.style.display !== 'none' && (hmNow._tvExplicitOpen || ui._isPointerInHybridMergePopover)) return;
                        if (!ui.isMouseOverChart || ui._mouseIsDownInChart || ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return;
                        renderDesktopClusterPicker(ui, snapCluster, snapAd, iframeDoc, null, snapRect);
                    }, 110);
                }
                return;
            }
            if (ui._clusterHoverDwellTimer) {
                clearTimeout(ui._clusterHoverDwellTimer);
                ui._clusterHoverDwellTimer = null;
            }
            if (ui._hoveredClusterKey != null && activeHoverTicket == null) {
                const ar = ui._hoveredClusterAnchorRect;
                const ifEl2 = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
                const ifR2 = ifEl2 && ifEl2.getBoundingClientRect ? ifEl2.getBoundingClientRect() : { left: 0, top: 0 };
                const inAnchor = Boolean(
                    (ar && ar.key === ui._hoveredClusterKey && localX >= ar.left - 12 && localX <= ar.right + 12 && localY >= ar.top - 12 && localY <= ar.bottom + 12)
                    || isPointInClusterHoverZone(ui, ifR2.left + e.clientX, ifR2.top + e.clientY)
                );
                if (inAnchor) {
                    if (ui._clusterHoverExitTimer) {
                        clearTimeout(ui._clusterHoverExitTimer);
                        ui._clusterHoverExitTimer = null;
                    }
                    return;
                }
                if (!ui._clusterHoverExitTimer) {
                    ui._clusterHoverExitTimer = setTimeout(() => {
                        ui._clusterHoverExitTimer = null;
                        if (ui._isPointerInClusterPicker || shouldKeepHoverAlive(ui)) return;
                        hideDesktopClusterPicker(ui);
                    }, 280);
                }
            }

            const activeOrigRect = (ui._hoveredOrderOrigRect && String(ui._hoveredOrderOrigRect.ticket) === String(activeHoverTicket))
                ? ui._hoveredOrderOrigRect
                : (ui._hoverScaleState && ui._hoverScaleState.isExpanded && String(ui._hoverScaleState.ticket) === String(activeHoverTicket) ? ui._hoverScaleState.hoverOrigRect : null);
            if (foundTicket == null && activeHoverTicket != null && activeOrigRect) {
                const hr = activeOrigRect;
                const pad = 10;
                if (localX >= hr.left - pad && localX <= hr.right + pad && localY >= hr.top - pad && localY <= hr.bottom + pad) {
                    const curM = hr.adapter ? ui._getLineCanvasHitMetrics(hr.adapter) : null;
                    const curY = curM && Number.isFinite(curM.y) ? curM.y : NaN;
                    const curCenterX = (curM && curM.cache && Number.isFinite(curM.cache.left) && Number.isFinite(curM.cache.right))
                        ? (curM.cache.left + curM.cache.right) / 2
                        : NaN;
                    const origCenterX = Number.isFinite(hr.centerX) ? hr.centerX : ((hr.left + hr.right) / 2);
                    if (!Number.isFinite(curY) || Math.abs(curY - hr.centerY) > 6 || !Number.isFinite(curCenterX) || Math.abs(curCenterX - origCenterX) > 6) {
                        foundTicket = ui._hoveredOrderTicket;
                        hoverSource = 'pill';
                        foundAdapter = hr.adapter;
                    }
                }
            }

            if (foundTicket == null && activeHoverTicket != null && isInOrderCorridor(ui, ui._hoveredOrderTicket, localX, localY)) {
                foundTicket = ui._hoveredOrderTicket;
                hoverSource = 'corridor';
                if (!foundAdapter && ui._hoveredLineAdapter) {
                    foundAdapter = ui._hoveredLineAdapter;
                }
                if (!hoveredQtyTarget && ui._hoveredLineTarget && ui._hoveredLineTarget.pos && String(ui._hoveredLineTarget.pos.ticket) === activeHoverTicket) {
                    hoveredQtyTarget = ui._hoveredLineTarget;
                }
            }

            if (ui._hoverProjTimer) {
                clearTimeout(ui._hoverProjTimer);
                ui._hoverProjTimer = null;
            }
            if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            if (!hoveredQtyTarget) {
                ui._hoverProjPinnedTarget = null;
                ui._hoverProjOrigQtyRect = null;
                ui._hoveredLineTarget = null;
            } else {
                ui._hoveredLineTarget = hoveredQtyTarget;
            }
            if (foundTicket == null && e && e.target && e.target.style && e.target.style.cursor === 'pointer') {
                e.target.style.cursor = '';
            }

            const nextTicketStr = foundTicket != null ? String(foundTicket) : '';
            const curTicketStr = ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : '';
            const nextStealthKey = foundStealthTarget ? `${foundStealthTarget.ticket}:${foundStealthTarget.field}` : '';
            const curStealthKey = ui._hoveredStealthTarget ? `${ui._hoveredStealthTarget.ticket}:${ui._hoveredStealthTarget.field}` : '';

            if (isAutoCancelCloseConfirm(ui)) {
                const closeTicket = ui._pendingTargetConfirm.ticket;
                if (String(foundTicket) === String(closeTicket) || isInOrderCorridor(ui, closeTicket, localX, localY)) {
                    clearCloseAutoCancel(ui);
                } else {
                    scheduleCloseAutoCancel(ui, 180);
                }
            } else {
                clearCloseAutoCancel(ui);
            }

            if (foundTicket == null && foundStealthTarget == null) {
                const hmIfEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || (iframeDoc && iframeDoc.defaultView && iframeDoc.defaultView.frameElement);
                const hmIfR = hmIfEl && hmIfEl.getBoundingClientRect ? hmIfEl.getBoundingClientRect() : { left: 0, top: 0 };
                const hmVpX = Number.isFinite(e.clientX) ? (hmIfR.left + e.clientX) : NaN;
                const hmVpY = Number.isFinite(e.clientY) ? (hmIfR.top + e.clientY) : NaN;
                if (isPointInHybridHoverZone(ui, hmVpX, hmVpY)) {
                    if (typeof ui._clearOrderHoverExit === 'function') ui._clearOrderHoverExit();
                    if (ui._hybridHoverExitTimer) { clearTimeout(ui._hybridHoverExitTimer); ui._hybridHoverExitTimer = null; }
                    return;
                }
                ui._clearOrderHoverDwell();
                if ((ui._pendingTargetConfirm && !isAutoCancelCloseConfirm(ui)) || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) {
                    ui._clearOrderHoverExit();
                    return;
                }
                if (curTicketStr !== '' || curStealthKey !== '') {
                    hideCrosshairQuickRail(ui);
                    if (!ui._orderHoverExitTimer) {
                        const exitGraceMs = (ui._hoverScaleState && ui._hoverScaleState.isExpanded) ? 340 : 240;
                        ui._orderHoverExitTimer = setTimeout(() => {
                            ui._orderHoverExitTimer = null;
                            if (ui._isPointerInClusterPicker || shouldKeepHoverAlive(ui) || ui._pendingTargetConfirm || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) return;
                            dismissClusterAndHover(ui, iframeDoc);
                        }, exitGraceMs);
                    }
                } else if (ui._hoveredClusterKey == null) {
                    syncCrosshairQuickRail(ui, e, iframeDoc, e.target);
                } else {
                    hideCrosshairQuickRail(ui);
                }
            } else if (curTicketStr === nextTicketStr && (curTicketStr !== '' || curStealthKey === nextStealthKey)) {
                hideCrosshairQuickRail(ui);
                ui._hoverFromDock = false;
                ui._clearOrderHoverDwell();
                ui._clearOrderHoverExit();
                ui._applyChartHoverState(foundTicket, foundStealthTarget, iframeDoc, foundAdapter);
            } else {
                ui._hoverFromDock = false;
                ui._clearOrderHoverExit();
                const effSource = hoverSource || 'pill';
                const dwellMs = curTicketStr !== '' ? 0 : 75;
                const maxJitter = 12;
                const p = ui._orderHoverPending;
                const movedDist = p ? Math.hypot(localX - p.anchorX, localY - p.anchorY) : Infinity;
                const sameCandidate = Boolean(
                    p &&
                    p.ticketStr === nextTicketStr &&
                    p.stealthKey === nextStealthKey &&
                    p.hoverSource === effSource
                );
                if (!sameCandidate || movedDist > maxJitter) {
                    ui._clearOrderHoverDwell();
                    const snapTicket = foundTicket;
                    const snapStealth = foundStealthTarget;
                    const snapAdapter = foundAdapter;
                    ui._orderHoverPending = {
                        ticketStr: nextTicketStr,
                        stealthKey: nextStealthKey,
                        hoverSource: effSource,
                        anchorX: localX,
                        anchorY: localY,
                    };
                    ui._orderHoverDwellTimer = setTimeout(() => {
                        ui._orderHoverDwellTimer = null;
                        ui._orderHoverPending = null;
                        if (!ui.isMouseOverChart || ui._mouseIsDownInChart || ui._isDraggingTargetLine || (ui._posDragSession && ui._posDragSession.activated)) {
                            return;
                        }
                        ui._applyChartHoverState(snapTicket, snapStealth, iframeDoc, snapAdapter);
                    }, dwellMs);
                }
            }
        } catch (_) {}
    }

    function refreshOrderGroupHighlight(ui, iframeDocOverride = null) {
        if (!ui || ui._tvInRefreshGroupHighlight) return;
        ui._tvInRefreshGroupHighlight = true;
        try {
        if (!ui._pendingTargetConfirm) {
            ui._mobSheetDockPos = null;
            ui._mobSheetCollapsed = false;
        }
        const entries = ui._getAllChartGroupEntries();
        if (!ui._mouseIsDownInChart && !ui._isDraggingTargetLine && !(ui._posDragSession && ui._posDragSession.activated) && !ui._pendingTargetConfirm && ui._hoveredOrderTicket == null) {
            let needClusterHeal = Boolean(ui._tvDeferredSelfHealLayout);
            if (!needClusterHeal) {
                for (const [, d] of entries) {
                    if (!d || d.destroyed || (typeof ui._isDraftGroupEntry === 'function' && ui._isDraftGroupEntry(d))) continue;
                    for (const ad of [d.posLine, d.line, d.tpLine, d.slLine, d.dynSlLine]) {
                        if (ad && !ad._tvLayoutSeenByCluster) {
                            const m = typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(ad) : null;
                            if (m && Number.isFinite(m.y) && m.cache && Number.isFinite(m.cache.left) && Number.isFinite(m.cache.right)) {
                                needClusterHeal = true;
                                break;
                            }
                        }
                    }
                    if (needClusterHeal) break;
                }
            }
            if (needClusterHeal) layoutOverlappingChartLines(ui);
        }
        const multi = ui._getChartGroupCount() > 1;
        const dragActiveTicket = (ui._posDragSession && ui._posDragSession.pos && ui._posDragSession.pos.ticket)
            || ui._draggingTargetTicket
            || (ui._pendingTargetConfirm && ui._pendingTargetConfirm.ticket)
            || null;
        const hoverTicket = ui._hoveredOrderTicket != null ? ui._hoveredOrderTicket : null;
        const focusedTicket = multi ? ui._focusedOrderTicket : null;
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const editTicket = (ui._pendingTargetConfirm && !ui._pendingTargetConfirm.clusterBundle && ui._pendingTargetConfirm.ticket != null) ? ui._pendingTargetConfirm.ticket : null;
        const isolateTarget = editTicket ?? hoverTicket ?? dragActiveTicket ?? null;
        const isolateEntry = isolateTarget != null ? entries.find(([t, d]) => d && !d.destroyed && String(t) === String(isolateTarget)) : null;
        const isolateData = isolateEntry ? isolateEntry[1] : null;
        const isolateExists = Boolean(isolateEntry);
        const isolateMergedChildSet = (isolateData && isolateData.isMergedTargetEntry && Array.isArray(isolateData.mergedTarget?.tickets))
            ? new Set(isolateData.mergedTarget.tickets.map(String))
            : null;
        if (isolateExists) {
            if (ui._hoverFromDock) {
                ui._activeClusterSelection = null;
                ui._hoveredClusterKey = null;
                hideDesktopClusterPicker(ui);
            } else if (!ui._hoverFromExecMarker && !ui._activeClusterSelection && !ui._pendingTargetConfirm && !ui._isDraggingTargetLine && !(ui._posDragSession && ui._posDragSession.activated) && !_getMobileViewportMetrics(ui).isMobileLayout && ui._hoveredOrderTicket != null) {
                const autoCluster = _findLiveClusterForTicket(ui, ui._hoveredOrderTicket, ui._hoveredClusterKey || null);
                if (autoCluster && String(ui._tvExpandedClusterKey || '') !== String(autoCluster.key)) {
                    ui._activeClusterSelection = { bundle: autoCluster, selectedTicket: String(ui._hoveredOrderTicket) };
                    ui._hoveredClusterKey = autoCluster.key;
                }
            }
            if (!ui._activeClusterSelection && !ui._isPointerInClusterPicker) hideDesktopClusterPicker(ui);
            ui._mobileClusterKey = null;
        } else {
            const hadSel = Boolean(ui._activeClusterSelection);
            ui._activeClusterSelection = null;
            const pkOpen = typeof document !== 'undefined' ? document.getElementById('tv-cluster-picker') : null;
            const keepOpenPicker = Boolean(
                ui._isPointerInClusterPicker
                || ui._hoveredClusterKey
                || (pkOpen && pkOpen.style.display !== 'none' && pkOpen.matches && pkOpen.matches(':hover'))
            );
            if (hadSel && !keepOpenPicker) hideDesktopClusterPicker(ui);
        }
        const expKey = (!isolateExists && ui._tvExpandedClusterKey) ? String(ui._tvExpandedClusterKey) : '';
        const expCluster = (expKey && ui._tvAllEntryClustersByKey) ? ui._tvAllEntryClustersByKey.get(expKey) : null;
        const activeClusterEdit = (ui._posDragSession && ui._posDragSession.activated && ui._posDragSession.clusterBundle)
            || (ui._pendingTargetConfirm && ui._pendingTargetConfirm.clusterBundle)
            || null;
        const keepEditClusterLead = Boolean(activeClusterEdit && isolateExists && String(isolateTarget) === String(activeClusterEdit.leaderTicket));
        const hiddenAds = ((!isolateExists || keepEditClusterLead) && ui._tvClusterHiddenAdapters) ? ui._tvClusterHiddenAdapters : null;
        const adClusters = ((!isolateExists || keepEditClusterLead) && ui._tvClusterByAdapter) ? ui._tvClusterByAdapter : null;
        const actClusterSel = (ui._activeClusterSelection && ui._activeClusterSelection.bundle) ? ui._activeClusterSelection : null;
        const actClusterB = actClusterSel ? actClusterSel.bundle : null;
        const rawHiddenAds = ui._tvClusterHiddenAdapters || null;
        const rawAdClusters = ui._tvClusterByAdapter || null;

        for (const [ticket, data] of entries) {
            if (!data || data.destroyed) continue;
            const posLike = data.pos || (data.ord ? ui._asPositionLikeForOrd(data.ord) : null);
            const isDraft = Boolean(posLike && (posLike.isDraft || String(posLike.ticket) === '__DRAFT__'));
            let width = 1;
            let opacity = 1;

            const isHovered = hoverTicket != null && String(ticket) === String(hoverTicket);
            const isDragActive = dragActiveTicket != null && String(ticket) === String(dragActiveTicket);
            const isLinkedMergedParent = Boolean(
                isolateExists && (
                    (isolateMergedChildSet && isolateMergedChildSet.has(String(ticket))) ||
                    (data.isMergedTargetEntry && Array.isArray(data.mergedTarget?.tickets) && data.mergedTarget.tickets.some(mt => String(mt) === String(isolateTarget)))
                )
            );
            const hiddenByHover = Boolean(isolateExists && !isDraft && String(ticket) !== String(isolateTarget) && !isLinkedMergedParent);
            const entryAd = data.posLine || data.line;
            const isEditingThis = Boolean(ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === String(ticket));
            const editLineObj = isEditingThis ? _resolveShiftLineForPending(ui._pendingTargetConfirm) : null;
            const rawEntryCluster = (adClusters && entryAd) ? adClusters.get(entryAd) : null;
            const clusterBundle = keepEditClusterLead
                ? (String(ticket) === String(activeClusterEdit.leaderTicket) ? (rawEntryCluster || activeClusterEdit) : null)
                : rawEntryCluster;
            const isClusterLeader = Boolean(clusterBundle && String(clusterBundle.leaderTicket) === String(ticket));
            const isClusterPeer = Boolean((hiddenAds && entryAd && hiddenAds.has(entryAd)) || ((!isolateExists || keepEditClusterLead) && ui._tvClusterHiddenPeers && ui._tvClusterHiddenPeers.has(String(ticket))));
            const isActDraggingThis = Boolean(ui._posDragSession && ui._posDragSession.activated && String(ui._posDragSession.pos?.ticket) === String(ticket));
            const isSameOrdRoleHidden = (ad, adRole) => {
                if (!ad) return false;
                if (isActDraggingThis && ui._posDragSession.activeTargetType === adRole) return false;
                if (isEditingThis && editLineObj && ad === editLineObj) return false;
                if (hiddenAds && hiddenAds.has(ad)) return true;
                if (isolateExists && !hiddenByHover && ad._tvClusterHiddenPeer && rawHiddenAds && rawHiddenAds.has(ad)) {
                    if (actClusterSel && actClusterSel.selectedMemberKey && String(actClusterSel.selectedTicket) === String(ticket)) {
                        return String(actClusterSel.selectedRole || '') !== String(adRole);
                    }
                    return true;
                }
                if (isolateExists && !hiddenByHover && actClusterB && actClusterSel && String(actClusterSel.selectedTicket) === String(ticket)) {
                    const selRole = String(actClusterSel.selectedRole || '');
                    const inSameCluster = Array.isArray(actClusterB.members) && actClusterB.members.some(m => m && String(m.ticket) === String(ticket) && _getMemberRole(actClusterB, m) === adRole);
                    if (inSameCluster && selRole && selRole !== adRole && actClusterB.hasMixedRoles) {
                        return true;
                    }
                }
                return false;
            };
            const isEditingStopOrDyn = Boolean(isEditingThis && editLineObj && (editLineObj === data.slLine || editLineObj === data.dynSlLine));
            const tpClusterL = (isEditingThis && editLineObj === data.tpLine)
                ? null
                : ((adClusters && data.tpLine) ? adClusters.get(data.tpLine) : null);
            const slClusterL = isEditingStopOrDyn
                ? null
                : ((!isolateExists || (!hiddenByHover && ui._hoveredLineAdapter !== data.slLine && !(actClusterSel && String(actClusterSel.selectedTicket) === String(ticket))))
                    ? (rawAdClusters && data.slLine ? rawAdClusters.get(data.slLine) : null)
                    : ((adClusters && data.slLine) ? adClusters.get(data.slLine) : null));
            const dynClusterL = isEditingStopOrDyn
                ? null
                : ((adClusters && data.dynSlLine) ? adClusters.get(data.dynSlLine) : null);
            const tpPeer = isSameOrdRoleHidden(data.tpLine, 'tp');
            const slPeer = isSameOrdRoleHidden(data.slLine, 'sl');
            const dynPeer = isSameOrdRoleHidden(data.dynSlLine, 'dyn');
            const expHasTicket = Boolean(expCluster && expCluster.tickets && expCluster.tickets.includes(String(ticket)));
            const dimByExpCluster = Boolean(expCluster && !isDraft && !expHasTicket);

            if (hiddenByHover) {
                width = 1;
                opacity = 0;
            } else if (dimByExpCluster) {
                width = 1;
                opacity = 0.16;
            } else if (multi && !isDraft) {
                const primaryActive = dragActiveTicket ?? focusedTicket;
                const isFocused = primaryActive != null && String(ticket) === String(primaryActive);
                if (isHovered || isDragActive || isFocused || isClusterLeader || (expCluster && expHasTicket)) {
                    width = 1;
                    opacity = 1;
                } else {
                    width = 1;
                    opacity = 0.68;
                }
            }
            const isPend = Boolean(data.isPendingOrderData);
            const freezeNearFlicker = isHovered || isDragActive;
            const tpNear = !hiddenByHover && !freezeNearFlicker && !isPend && multi && data.tpLine && posLike && ui._isTargetNearMarketPrice(posLike, data.pendingTpPrice != null ? data.pendingTpPrice : posLike.tp, 'tp');
            const slNear = !hiddenByHover && !freezeNearFlicker && !isPend && multi && data.slLine && posLike && ui._isTargetNearMarketPrice(posLike, data.pendingSlPrice != null ? data.pendingSlPrice : posLike.sl, 'sl');
            const dynNear = !hiddenByHover && !freezeNearFlicker && !isPend && multi && data.dynSlLine && posLike && ui._isTargetNearMarketPrice(posLike, data.pendingDynSlPrice != null ? data.pendingDynSlPrice : (ui._getDynamicSlRuleForPos(posLike)?.trigger_price || 0), 'dyn_sl');
            const tpNext = Boolean(!hiddenByHover && !freezeNearFlicker && !isPend && multi && ui._nearestTargetKeys && ui._nearestTargetKeys.has(`${ticket}:tp`));
            const slNext = Boolean(!hiddenByHover && !freezeNearFlicker && !isPend && multi && ui._nearestTargetKeys && ui._nearestTargetKeys.has(`${ticket}:sl`));
            const dynNext = Boolean(!hiddenByHover && !freezeNearFlicker && !isPend && multi && ui._nearestTargetKeys && ui._nearestTargetKeys.has(`${ticket}:dyn_sl`));
            if (!isDraft && (isHovered || isDragActive)) {
                width = 1;
                opacity = 1;
            }
            const editRoleSig = isEditingThis && editLineObj
                ? (editLineObj === data.tpLine ? 'tp' : (editLineObj === data.slLine ? 'sl' : (editLineObj === data.dynSlLine ? 'dyn' : 'main')))
                : '';
            let editOverlapMask = 0;
            if (isEditingThis && editLineObj && typeof ui._getLineCanvasHitMetrics === 'function') {
                const em = ui._getLineCanvasHitMetrics(editLineObj);
                const ey = em && Number.isFinite(em.y) ? em.y : null;
                if (ey != null) {
                    const sibs = [[data.posLine || data.line, 1], [data.tpLine, 2], [data.slLine, 4], [data.dynSlLine, 8]];
                    for (const [sa, bit] of sibs) {
                        if (!sa || sa === editLineObj) continue;
                        const sm = ui._getLineCanvasHitMetrics(sa);
                        if (sm && Number.isFinite(sm.y) && Math.abs(sm.y - ey) < 28) editOverlapMask |= bit;
                    }
                }
            }
            const cSigRoles = (cb) => (cb && Array.isArray(cb.roles)) ? cb.roles.join('+') : '';
            const clusterSig = isClusterLeader ? `L${clusterBundle.count}:${cSigRoles(clusterBundle)}:${clusterBundle.totalLots}:${clusterBundle.totalPnl.toFixed(2)}` : (isClusterPeer ? 'P' : 'N');
            const tgtClusterSig = `${tpClusterL ? `TL${tpClusterL.count}:${cSigRoles(tpClusterL)}:${tpClusterL.totalLots}` : (tpPeer ? 'TP' : 'TN')}:${slClusterL ? `SL${slClusterL.count}:${cSigRoles(slClusterL)}:${slClusterL.totalLots}` : (slPeer ? 'SP' : 'SN')}:${dynClusterL ? `DL${dynClusterL.count}:${cSigRoles(dynClusterL)}:${dynClusterL.totalLots}` : (dynPeer ? 'DP' : 'DN')}`;
            const expSig = expCluster ? (expHasTicket ? 'EX' : 'ED') : '';
            const aggClusterGlow = (cb, r) => {
                if (!cb || !Array.isArray(cb.members)) return null;
                let hasArmed = false;
                for (const cm of cb.members) {
                    const cg = _resolveTargetGlowMode(ui, cm.pos, cm.data, _getMemberRole(cb, cm) || r);
                    if (cg === 'gapped') return 'gapped';
                    if (cg === 'armed') hasArmed = true;
                }
                return hasArmed ? 'armed' : null;
            };
            const tpGlowMode = data.tpLine ? ((tpClusterL && aggClusterGlow(tpClusterL, 'tp')) || _resolveTargetGlowMode(ui, posLike, data, 'tp')) : null;
            const slGlowMode = data.slLine ? ((slClusterL && aggClusterGlow(slClusterL, 'sl')) || _resolveTargetGlowMode(ui, posLike, data, 'sl')) : null;
            const dynGlowMode = data.dynSlLine ? ((dynClusterL && aggClusterGlow(dynClusterL, 'dyn')) || _resolveTargetGlowMode(ui, posLike, data, 'dyn')) : null;
            const glowSig = `${tpGlowMode || ''}:${slGlowMode || ''}:${dynGlowMode || ''}`;
            const netExitSig = (data.ord && data.ord.reduceOnly && data.ord.netExitRole) ? String(data.ord.netExitRole) : '';
            const linePresSig = `${data.tpLine ? 1 : 0}${data.slLine ? 1 : 0}${data.dynSlLine ? 1 : 0}`;
            const visKey = `${width}:${opacity}:${isHovered ? 1 : 0}:${isDragActive ? 1 : 0}:${isEditingThis ? `1:${editRoleSig}:${editOverlapMask}` : '0'}:${tpNear ? 1 : 0}:${slNear ? 1 : 0}:${dynNear ? 1 : 0}:${tpNext ? 1 : 0}:${slNext ? 1 : 0}:${dynNext ? 1 : 0}:${isPend ? 1 : 0}:${netExitSig}:${isDark ? 1 : 0}:${clusterSig}:${tgtClusterSig}:${expSig}:${glowSig}:${linePresSig}`;

            if (data._groupVisKey !== visKey) {
                data._groupVisKey = visKey;
                const isBuy = String((posLike && posLike.type) || 'BUY').toUpperCase() === 'BUY';
                const entryOverlap = Boolean(editOverlapMask & 1);
                const entryOp = isClusterPeer ? 0 : (entryOverlap ? 0.14 : opacity);
                const entryHideAxis = Boolean(hiddenByHover || isClusterPeer || dimByExpCluster || entryOverlap || entryOp <= 0.01);
                try {
                    if (data.posLine) {
                        data.posLine._tvMixedBuySell = (clusterBundle && clusterBundle.isMixed && !isolateExists) ? clusterBundle.mixedMeta : null;
                        data.posLine._tvHideAxisLabel = entryHideAxis;
                        if (data.pos && typeof ui.applyPositionLineProperties === 'function') {
                            ui.applyPositionLineProperties(data.posLine, data.pos, data);
                        }
                        if (typeof data.posLine.setLineWidth === 'function') data.posLine.setLineWidth(width);
                        ui._stylePositionLine(data.posLine, isBuy, entryOp);
                        if (data.posLine._tvMixedBuySell && entryOp > 0.01) {
                            const mixBrd = '#475569';
                            data.posLine.setBodyBorderColor?.(mixBrd).setQuantityBorderColor?.(mixBrd);
                        }
                        ui._patchLineOrderIdCanvasRenderer(data.posLine, ticket, entryOp, 'main');
                        ui._forceLineRedraw(data.posLine);
                    }
                    if (data.line && !isDraft) {
                        const netExitRole = (data.ord && data.ord.reduceOnly && (data.ord.netExitRole === 'tp' || data.ord.netExitRole === 'sl'))
                            ? data.ord.netExitRole
                            : '';
                        data.line._tvIsEntryLine = !netExitRole;
                        data.line._tvMixedBuySell = (clusterBundle && clusterBundle.isMixed && !isolateExists) ? clusterBundle.mixedMeta : null;
                        data.line._tvHideAxisLabel = entryHideAxis;
                        if (data.ord && typeof ui.applyPendingOrderLineProperties === 'function') {
                            ui.applyPendingOrderLineProperties(data.line, data.ord, data);
                        }
                        if (typeof data.line.setLineWidth === 'function') data.line.setLineWidth(width);
                        const pendColor = (data.line._tvMixedBuySell && entryOp > 0.01)
                            ? '#475569'
                            : (netExitRole === 'tp'
                                ? '#089981'
                                : (netExitRole === 'sl'
                                    ? '#f97316'
                                    : (isBuy ? '#2962ff' : '#f23645')));
                        ui._styleOrderTargetLine(data.line, pendColor, entryOp);
                        if (netExitRole && typeof data.line.setLineStyle === 'function') {
                            data.line.setLineStyle(1);
                        }
                        const pendPillBg = entryOp <= 0.01
                            ? 'rgba(0, 0, 0, 0)'
                            : ((data.line._tvMixedBuySell || netExitRole)
                                ? (isDark ? '#1e222d' : '#ffffff')
                                : (isDark
                                    ? (isBuy ? 'rgba(30, 58, 138, 0.42)' : 'rgba(127, 29, 29, 0.42)')
                                    : (isBuy ? 'rgba(239, 246, 255, 0.96)' : 'rgba(254, 242, 242, 0.96)')));
                        if (typeof data.line.setBodyBackgroundColor === 'function') data.line.setBodyBackgroundColor(pendPillBg);
                        ui._patchLineOrderIdCanvasRenderer(data.line, ticket, entryOp, netExitRole || 'main');
                        ui._forceLineRedraw(data.line);
                    } else if (data.line && isDraft && (!data.line._tvOrderRendererPatched || String(data.line._tvGroupTicket || '') !== String(ticket))) {
                        data.line._tvMixedBuySell = null;
                        data.line._tvHideAxisLabel = false;
                        ui._patchLineOrderIdCanvasRenderer(data.line, ticket, 1, 'main');
                        ui._forceLineRedraw(data.line);
                    }
                    const tpOverlap = Boolean(editOverlapMask & 2);
                    const slOverlap = Boolean(editOverlapMask & 4);
                    const dynOverlap = Boolean(editOverlapMask & 8);
                    const tpOp = (hiddenByHover || tpPeer) ? 0 : (tpOverlap ? 0.14 : (dimByExpCluster ? opacity : (tpClusterL ? 1 : (tpNear ? 1 : (tpNext ? 0.95 : opacity)))));
                    const slOp = (hiddenByHover || slPeer) ? 0 : (slOverlap ? 0.14 : (dimByExpCluster ? opacity : (slClusterL ? 1 : (slNear ? 1 : (slNext ? 0.95 : opacity)))));
                    if (data.tpLine) {
                        const tpW = tpNear ? 2 : width;
                        data.tpLine._tvGlowMode = tpGlowMode || null;
                        data.tpLine._tvMixedBuySell = (tpClusterL && tpClusterL.isMixed && !isolateExists) ? tpClusterL.mixedMeta : null;
                        data.tpLine._tvHideAxisLabel = Boolean(hiddenByHover || tpPeer || dimByExpCluster || tpOverlap || tpOp <= 0.01);
                        if (data.isMergedTargetEntry && typeof data._applyMergedTargetProps === 'function') {
                            data._applyMergedTargetProps();
                        } else if (data.pos && typeof ui.applyTpOrderProperties === 'function') {
                            ui.applyTpOrderProperties(data.tpLine, data.pos, data);
                        } else if (data.isPendingOrderData && data.ord && typeof ui.applyPendingTargetLineProperties === 'function') {
                            ui.applyPendingTargetLineProperties(data.tpLine, data.ord, data, 'tp');
                        }
                        if (typeof data.tpLine.setLineWidth === 'function') data.tpLine.setLineWidth(tpW);
                        ui._styleOrderTargetLine(data.tpLine, '#089981', tpOp);
                        ui._patchLineOrderIdCanvasRenderer(data.tpLine, ticket, tpOp, 'tp');
                        ui._forceLineRedraw(data.tpLine);
                    }
                    if (data.slLine) {
                        const slW = slNear ? 2 : width;
                        data.slLine._tvGlowMode = slGlowMode || null;
                        data.slLine._tvMixedBuySell = (slClusterL && slClusterL.isMixed && !isolateExists) ? slClusterL.mixedMeta : null;
                        data.slLine._tvHideAxisLabel = Boolean(hiddenByHover || slPeer || dimByExpCluster || slOverlap || slOp <= 0.01);
                        if (data.isMergedTargetEntry && typeof data._applyMergedTargetProps === 'function') {
                            data._applyMergedTargetProps();
                        } else if (data.pos && typeof ui.applySlOrderProperties === 'function') {
                            ui.applySlOrderProperties(data.slLine, data.pos, data);
                        } else if (data.isPendingOrderData && data.ord && typeof ui.applyPendingTargetLineProperties === 'function') {
                            ui.applyPendingTargetLineProperties(data.slLine, data.ord, data, 'sl');
                        }
                        if (typeof data.slLine.setLineWidth === 'function') data.slLine.setLineWidth(slW);
                        ui._styleOrderTargetLine(data.slLine, '#f97316', slOp);
                        ui._patchLineOrderIdCanvasRenderer(data.slLine, ticket, slOp, 'sl');
                        ui._forceLineRedraw(data.slLine);
                    }
                    if (data.dynSlLine) {
                        const dynW = dynNear ? 2 : width;
                        const dynOp = (hiddenByHover || dynPeer) ? 0 : (dynOverlap ? 0.14 : (dimByExpCluster ? opacity : (dynClusterL ? 1 : (dynNear ? 1 : (dynNext ? 0.95 : opacity)))));
                        data.dynSlLine._tvGlowMode = dynGlowMode || null;
                        data.dynSlLine._tvMixedBuySell = (dynClusterL && dynClusterL.isMixed && !isolateExists) ? dynClusterL.mixedMeta : null;
                        data.dynSlLine._tvHideAxisLabel = Boolean(hiddenByHover || dynPeer || dimByExpCluster || dynOverlap || dynOp <= 0.01);
                        if (posLike && typeof ui.applyDynSlOrderProperties === 'function') {
                            ui.applyDynSlOrderProperties(data.dynSlLine, posLike, data);
                        }
                        if (typeof data.dynSlLine.setLineWidth === 'function') data.dynSlLine.setLineWidth(dynW);
                        ui._styleOrderTargetLine(data.dynSlLine, '#8b5cf6', dynOp);
                        ui._patchLineOrderIdCanvasRenderer(data.dynSlLine, ticket, dynOp, 'dyn');
                        ui._forceLineRedraw(data.dynSlLine);
                    }
                    if (data.projTpLine) {
                        const projOp = hiddenByHover ? 0 : (dimByExpCluster ? opacity : Math.min(0.82, Math.max(0.32, opacity * 0.85)));
                        data.projTpLine._tvHideAxisLabel = Boolean(hiddenByHover || dimByExpCluster || projOp <= 0.01);
                        if (typeof data.projTpLine.setLineWidth === 'function') data.projTpLine.setLineWidth(1);
                        ui._styleOrderTargetLine(data.projTpLine, '#0d9488', projOp);
                        ui._patchLineOrderIdCanvasRenderer(data.projTpLine, ticket, projOp, 'tp');
                        ui._forceLineRedraw(data.projTpLine);
                    }
                    if (data.tpArmLine) {
                        const tpArmOp = (hiddenByHover || tpOp <= 0.01) ? 0 : Math.min(0.88, Math.max(0.32, tpOp * 0.85));
                        const tpArmAccent = data.lastTpArmMode === 'armed' ? '#8b5cf6' : '#0ea5e9';
                        data.tpArmLine._tvGlowMode = data.lastTpArmMode === 'armed' ? 'armed' : null;
                        data.tpArmLine._tvHideAxisLabel = Boolean(hiddenByHover || dimByExpCluster || tpArmOp <= 0.01);
                        if (typeof data.tpArmLine.setLineWidth === 'function') data.tpArmLine.setLineWidth(1);
                        ui._styleOrderTargetLine(data.tpArmLine, tpArmAccent, tpArmOp);
                        ui._patchLineOrderIdCanvasRenderer(data.tpArmLine, ticket, tpArmOp, 'tp');
                        ui._forceLineRedraw(data.tpArmLine);
                    }
                    if (data.slArmLine) {
                        const slArmOp = (hiddenByHover || slOp <= 0.01) ? 0 : Math.min(0.88, Math.max(0.32, slOp * 0.85));
                        const slArmAccent = data.lastSlArmMode === 'armed' ? '#8b5cf6' : '#f59e0b';
                        data.slArmLine._tvGlowMode = slGlowMode === 'gapped' ? 'gapped' : (data.lastSlArmMode === 'armed' ? 'armed' : null);
                        data.slArmLine._tvHideAxisLabel = Boolean(hiddenByHover || dimByExpCluster || slArmOp <= 0.01);
                        if (typeof data.slArmLine.setLineWidth === 'function') data.slArmLine.setLineWidth(1);
                        ui._styleOrderTargetLine(data.slArmLine, slArmAccent, slArmOp);
                        ui._patchLineOrderIdCanvasRenderer(data.slArmLine, ticket, slArmOp, 'sl');
                        ui._forceLineRedraw(data.slArmLine);
                    }
                    for (const [decoyAd, decoyColor, decoyRole] of [[data.tpDecoyLine, '#089981', 'tp'], [data.slDecoyLine, '#f97316', 'sl'], [data.dynSlDecoyLine, '#8b5cf6', 'sl']]) {
                        if (decoyAd && !decoyAd._tvOrderRendererPatched) {
                            ui._styleOrderTargetLine(decoyAd, decoyColor, 0.58);
                            ui._patchLineOrderIdCanvasRenderer(decoyAd, ticket, 0.58, decoyRole);
                            ui._forceLineRedraw(decoyAd);
                        }
                    }
                } catch (_) {}
            }
        }
        const iframeDoc = ui._resolveIframeDoc(iframeDocOverride);
        if (iframeDoc && !iframeDoc._tvHoverScaleBound) bindIframeInteractions(ui, iframeDoc);
        const oldTags = iframeDoc ? iframeDoc.getElementById('tv-order-group-tags') : null;
        if (oldTags) oldTags.style.display = 'none';
        const activePendingTicket = (dragActiveTicket != null && ui.nativeOrderLines && ui.nativeOrderLines.has(dragActiveTicket))
            ? dragActiveTicket
            : ((hoverTicket != null && ui.nativeOrderLines && ui.nativeOrderLines.has(hoverTicket)) ? hoverTicket : null);
        const cleanToolHide = Boolean(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode());
        const bracketTicket = cleanToolHide
            ? null
            : (activePendingTicket ?? (dragActiveTicket ?? hoverTicket ?? (multi ? focusedTicket : null) ?? (ui._hoveredStealthTarget ? ui._hoveredStealthTarget.ticket : null)));
        ui._renderOrderGroupBracket(iframeDoc, bracketTicket);
        if (cleanToolHide) {
            const pk = document.getElementById('tv-cluster-picker');
            if (pk) pk.style.display = 'none';
            const sz = iframeDoc ? iframeDoc.getElementById('tv-hover-safe-zone') : null;
            if (sz) sz.style.display = 'none';
        }
        syncClusterSideRail(ui, iframeDoc);
        syncMobileOrderHud(ui);
        syncExpandedClusterBar(ui);
        syncUniversalOrdersPill(ui, iframeDoc);
        } finally {
            ui._tvInRefreshGroupHighlight = false;
        }
    }

    function _redrawVisibleOrderLines(ui) {
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._forceLineRedraw !== 'function') return;
        for (const [, data] of ui._getAllChartGroupEntries()) {
            if (!data || data.destroyed) continue;
            const ads = [data.posLine, data.line, data.tpLine, data.slLine, data.dynSlLine, data.projTpLine, data.tpArmLine, data.slArmLine];
            for (const ad of ads) {
                if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                ui._forceLineRedraw(ad);
            }
        }
    }

    function _syncUniversalPillScrollFade(ui) {
        const pill = document.getElementById('tv-universal-orders-pill');
        if (!pill || pill.style.display === 'none') return;
        const faded = Boolean(ui && ui._tvChartScrolling && ui._tvChartScrollMobile);
        pill.style.opacity = faded ? '0.24' : '1';
        pill.style.pointerEvents = faded ? 'none' : 'auto';
    }

    function notifyChartScroll(ui, isMobileOrTouch = false) {
        if (!ui) return;
        const mobMode = Boolean(isMobileOrTouch || _getMobileViewportMetrics(ui).isMobileLayout);
        if (!mobMode) {
            ui._tvChartScrolling = false;
            ui._tvChartScrollMobile = false;
            if (ui._tvChartScrollTimer) {
                clearTimeout(ui._tvChartScrollTimer);
                ui._tvChartScrollTimer = null;
            }
            _syncUniversalPillScrollFade(ui);
            return;
        }
        const wasScrolling = Boolean(ui._tvChartScrolling);
        ui._tvChartScrolling = true;
        ui._tvChartScrollMobile = true;
        hideCrosshairQuickRail(ui);
        if (ui._mobTapQuickCtx) {
            ui._mobTapQuickCtx = null;
            hideMobileOrderHud(ui);
        }
        if (ui._tvChartScrollTimer) {
            clearTimeout(ui._tvChartScrollTimer);
            ui._tvChartScrollTimer = null;
        }
        ui._tvChartScrollTimer = setTimeout(() => {
            ui._tvChartScrollTimer = null;
            if (!ui._tvChartScrolling) return;
            ui._tvChartScrolling = false;
            _redrawVisibleOrderLines(ui);
            _syncUniversalPillScrollFade(ui);
        }, 280);
        if (!wasScrolling) {
            _redrawVisibleOrderLines(ui);
            _syncUniversalPillScrollFade(ui);
        }
    }

    function patchPriceAxisViews(ui, views) {
        if (!ui || !Array.isArray(views) || views.length === 0) return views;
        for (const v of views) {
            if (!v || typeof v.renderer !== 'function') continue;
            try {
                const rndr = v.renderer();
                if (!rndr || typeof rndr.draw !== 'function' || rndr._tvScrollAxisPatched) continue;
                rndr._tvScrollAxisPatched = true;
                const origAxisDraw = rndr.draw;
                rndr.draw = function (target) {
                    const ctx = target && target.context;
                    const sa = (ui._tvChartScrolling && ui._tvChartScrollMobile && ctx) ? 0.24 : 1;
                    if (sa < 1 && ctx) {
                        ctx.save();
                        ctx.globalAlpha *= sa;
                        try {
                            return origAxisDraw.apply(this, arguments);
                        } finally {
                            ctx.restore();
                        }
                    }
                    return origAxisDraw.apply(this, arguments);
                };
            } catch (_) {}
        }
        return views;
    }

    function findCardChipHit(ui, e) {
        if (!ui || !e || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return null;
        if (!e.target || (typeof ui._isMainChartCanvasTarget === 'function' && !ui._isMainChartCanvasTarget(e.target))) return null;
        const rect = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : null;
        if (!rect) return null;
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        for (const [ticket, data] of ui._getAllChartGroupEntries()) {
            if (!data || data.destroyed) continue;
            for (const ad of [data.posLine, data.line, data.tpLine, data.slLine, data.dynSlLine]) {
                if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                const m = ui._getLineCanvasHitMetrics(ad);
                const c = m && m.cache;
                if (!c || !Array.isArray(c._uiChipHits) || c._uiChipHits.length === 0) continue;
                if (!Number.isFinite(c.top) || !Number.isFinite(c.bottom) || localY < c.top - 4 || localY > c.bottom + 4) continue;
                for (const ch of c._uiChipHits) {
                    if (ch && Number.isFinite(ch.x1) && Number.isFinite(ch.x2) && localX >= ch.x1 - 1 && localX <= ch.x2 + 1) {
                        return { ticket: String(ticket), field: ch.field, isSet: Boolean(ch.isSet), orderTicket: ch.orderTicket || null, symbol: ch.symbol || null, accountId: ch.accountId || null, mtId: ch.mtId || null, role: ch.role || null, freeLots: Number(ch.freeLots || 0), data, adapter: ad };
                    }
                }
            }
        }
        return null;
    }

    function _clearPoolAddOutsideGuards() {
        const b = typeof window !== 'undefined' ? window._tvPoolAddDismissBound : null;
        if (!b) return;
        try { document.removeEventListener('mousedown', b.onDocDown, true); } catch (_) {}
        try { document.removeEventListener('touchstart', b.onDocDown, true); } catch (_) {}
        if (b.ifDoc) {
            try { b.ifDoc.removeEventListener('mousedown', b.onIfDown, true); } catch (_) {}
            try { b.ifDoc.removeEventListener('touchstart', b.onIfDown, true); } catch (_) {}
        }
        window._tvPoolAddDismissBound = null;
    }

    function openInlinePoolAddConfirm(ui, rawMt, adapter = null, data = null) {
        if (!ui || !rawMt) return false;
        const cSym = String(rawMt.symbol || ui.currentSymbol || '').split(':').pop().toUpperCase().trim();
        const latestMts = (window.TradingEngine && typeof window.TradingEngine.getMergedTargets === 'function')
            ? (window.TradingEngine.getMergedTargets(cSym) || [])
            : [];
        const mt = latestMts.find(m => m && String(m.id) === String(rawMt.id)) || rawMt;
        const role = mt && mt.role === 'sl' ? 'sl' : 'tp';
        const poolSummary = (window.TradingEngine && typeof window.TradingEngine.getExitPoolSummary === 'function')
            ? window.TradingEngine.getExitPoolSummary(mt.symbol || cSym)
            : null;
        const freeLots = poolSummary && poolSummary[role] ? Math.max(0, Math.round(Number(poolSummary[role].remainingFreeLots || 0) * 1e6) / 1e6) : 0;
        if (!(freeLots > 1e-6)) {
            window.FyersAPI?.showToast?.(`No extra ${role.toUpperCase()} qty left to add`, 'info');
            return false;
        }
        window.TVDraftOrderModes?.hideHybridMergePopover?.(ui);
        hideDesktopClusterPicker(ui);
        hideMobileOrderHud(ui);
        hideCrosshairQuickRail(ui);
        if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();

        const mtKey = `mt_${mt.id}`;
        const entryData = data || (ui._mergedTargetLines && ui._mergedTargetLines.get(mtKey)) || null;
        const targetAd = adapter || (entryData && (role === 'tp' ? entryData.tpLine : entryData.slLine)) || null;
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(mt.symbol || cSym) : 2;

        _clearPoolAddOutsideGuards();
        ui._pendingTargetConfirm = {
            actionType: 'pool_add_qty',
            _openedAt: Date.now(),
            key: `pool_add:${mt.id}`,
            ticket: mtKey,
            mergedTargetId: mt.id,
            mergedTarget: mt,
            freeLots,
            addLots: freeLots,
            isTpEdit: role !== 'sl',
            prevPrice: Number(mt.price || 0),
            nextPrice: Number(mt.price || 0),
            lineObj: targetAd,
            data: entryData,
            symbol: mt.symbol || ui.currentSymbol,
            accountId: mt.account_id || mt.accountId || null,
            decimals: dec,
            status: 'idle',
            statusText: '',
            _onRevert: () => {
                _clearPoolAddOutsideGuards();
                if (entryData && !entryData.destroyed && typeof entryData._applyMergedTargetProps === 'function') {
                    entryData.lastPx = null;
                    entryData.lastTxt = null;
                    entryData.lastQty = null;
                    entryData.lastFreeLots = null;
                    entryData._applyMergedTargetProps();
                }
            }
        };
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    function triggerCardChipAction(ui, hit) {
        if (!ui || !hit || hit.ticket == null || !hit.field) return false;
        const field = String(hit.field);
        if (field === 'pool_manage') {
            const mt = (hit.data && hit.data.mergedTarget) || null;
            if (!mt || !(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.openHybridManageMergedTarget === 'function')) return false;
            const existingPop = typeof document !== 'undefined' ? document.getElementById('tv-hybrid-merge-popover') : null;
            if (existingPop && existingPop.style.display !== 'none' && existingPop._tvManageMode && String(ui._activeHybridMergeMtId || '') === String(mt.id)) {
                window.TVDraftOrderModes.hideHybridMergePopover?.(ui);
                return true;
            }
            let anchorR = null;
            const ad = hit.adapter || (hit.data && (hit.data.tpLine || hit.data.slLine));
            const hm = ad && typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(ad) : null;
            const hc = hm && hm.cache;
            if (hc && hc.right > hc.left && typeof document !== 'undefined') {
                const docRef = typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null;
                const cv0 = (docRef && typeof ui._getMainChartPaneCanvas === 'function') ? ui._getMainChartPaneCanvas(docRef) : (docRef ? docRef.querySelector('canvas') : null);
                const cvR = cv0 && cv0.getBoundingClientRect ? cv0.getBoundingClientRect() : null;
                const ifEl = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                const ifR = ifEl && ifEl.getBoundingClientRect ? ifEl.getBoundingClientRect() : { left: 0, top: 0 };
                if (cvR) {
                    const ox = ifR.left + cvR.left;
                    const oy = ifR.top + cvR.top;
                    anchorR = { left: ox + hc.left, right: ox + hc.right, top: oy + hc.top, bottom: oy + (Number.isFinite(hc.bottom) ? hc.bottom : (hc.top + 22)), isLeft: Boolean(ad._tvBaseLineLoc && ad._tvBaseLineLoc.isLeft) };
                }
            }
            hideDesktopClusterPicker(ui);
            hideMobileOrderHud(ui);
            return window.TVDraftOrderModes.openHybridManageMergedTarget(ui, mt, anchorR, { explicit: true });
        }
        if (field === 'pool_add') {
            const mt = (hit.data && hit.data.mergedTarget) || null;
            if (!mt) return false;
            if (ui._pendingTargetConfirm && ui._pendingTargetConfirm.actionType === 'pool_add_qty' && String(ui._pendingTargetConfirm.mergedTargetId || '') === String(mt.id)) {
                ui._dismissTargetConfirmBar?.({ revert: true });
                return true;
            }
            _traceOrder('edit', `pool_add_click #${hit.ticket}`, { mtId: mt.id, freeLots: hit.freeLots || 0, role: mt.role });
            return openInlinePoolAddConfirm(ui, mt, hit.adapter, hit.data);
        }
        if (field === 'to_pool') {
            const subj = (hit.data && (hit.data.ord || hit.data.pos)) || null;
            const sym = hit.symbol || (subj && subj.symbol) || ui.currentSymbol;
            const roleToPool = hit.role === 'tp' ? 'tp' : 'sl';
            hideDesktopClusterPicker(ui);
            hideMobileOrderHud(ui);
            if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            _traceOrder('edit', `to_pool_click #${hit.ticket} (${roleToPool})`, { ticket: hit.ticket, orderTicket: hit.orderTicket || null, role: roleToPool });
            Promise.resolve(window.TradingEngine?.convertToPoolExit?.({
                symbol: sym,
                role: roleToPool,
                ticket: hit.orderTicket ? null : hit.ticket,
                orderTicket: hit.orderTicket || null,
                accountId: hit.accountId || (subj && subj.account_id) || null
            })).then((res) => {
                if (res && res.success === false) {
                    window.FyersAPI?.showToast?.(res.error || 'Could not convert to Pool Exit', 'error');
                } else {
                    ui?.syncNativeChartLines?.();
                    requestAnimationFrame?.(() => redrawVisibleOrderLines());
                }
            }).catch(() => {});
            return true;
        }
        if (field !== 'tp' && field !== 'sl' && field !== 'dyn_sl') return false;
        _traceOrder('edit', `card_chip_click #${hit.ticket} ${hit.isSet ? field.toUpperCase() : `+${field.toUpperCase()}`}`, {
            ticket: hit.ticket,
            field,
            isSet: Boolean(hit.isSet)
        });
        const data = hit.data;
        if (data && !data.destroyed && hit.isSet) {
            const curOrd = (data.isPendingOrderData && data.ord) ? data.ord : null;
            const curPos = !curOrd ? data.pos : null;
            ui._touchHoverPinned = false;
            hideMobileOrderHud(ui);
            if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
            const tgtAd = field === 'tp' ? data.tpLine : (field === 'sl' ? data.slLine : data.dynSlLine);
            if (curOrd && typeof ui._openPendingTargetPriceEditor === 'function') {
                ui._openPendingTargetPriceEditor(data, curOrd, field, tgtAd || data.line);
                return true;
            }
            if (curPos && typeof ui._openTargetPriceEditor === 'function') {
                ui._openTargetPriceEditor(data, curPos, field, tgtAd || data.posLine);
                return true;
            }
        }
        return triggerSeedPendingTarget(ui, hit.ticket, field);
    }

    function isReverseBtnHit(ui, e) {
        if (!ui || !e || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return null;
        if (!e.target || (typeof ui._isMainChartCanvasTarget === 'function' && !ui._isMainChartCanvasTarget(e.target))) return null;
        const rect = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : null;
        if (!rect) return null;
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        for (const [ticket, data] of ui._getAllChartGroupEntries()) {
            if (!data || data.destroyed) continue;
            const ad = data.posLine || data.line;
            if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
            const m = ui._getLineCanvasHitMetrics(ad);
            const c = m && m.cache;
            if (!c || !Number.isFinite(c._uiRevLeft) || !Number.isFinite(c._uiRevRight)) continue;
            if (localX >= c._uiRevLeft - 2 && localX <= c._uiRevRight + 2 && localY >= c.top - 5 && localY <= c.bottom + 5) {
                return { ticket: String(ticket), data, adapter: ad };
            }
        }
        return null;
    }

    function openReverseFlow(ui, ticket) {
        if (!ui || ticket == null || typeof ui._getAllChartGroupEntries !== 'function') return false;
        if (window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(ui?.currentSymbol)) {
            try { ui.showToast?.('Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.', 'info'); } catch (_) {}
            return false;
        }
        _traceOrder('edit', `reverse_open #${ticket}`, { ticket });
        const found = ui._getAllChartGroupEntries().find(([t, d]) => d && !d.destroyed && String(t) === String(ticket));
        if (!found) return false;
        const data = found[1];
        const isPending = Boolean(data.isPendingOrderData && data.ord);
        const subj = isPending ? data.ord : data.pos;
        if (!subj || subj.isDraft || String(subj.ticket) === '__DRAFT__') return false;
        if (typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
        const rawSide = String(subj.type || 'BUY').toUpperCase();
        const origSide = rawSide.includes('SELL') ? 'SELL' : 'BUY';
        const oppSide = origSide === 'BUY' ? 'SELL' : 'BUY';
        const symbol = subj.symbol || ui.currentSymbol;
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(symbol) : 2;
        const rawPx = Number(isPending ? subj.price : (subj.open_price || subj.price_open || 0));
        const origPrice = (typeof ui._roundTargetPrice === 'function' && rawPx > 0) ? ui._roundTargetPrice(rawPx, symbol) : Number(rawPx.toFixed(dec));
        const lots = Number(subj.lots || 0);
        ui._pendingTargetConfirm = {
            actionType: 'reverse_order',
            _openedAt: Date.now(),
            key: `reverse:${subj.ticket}`,
            ticket: subj.ticket,
            data,
            ord: isPending ? subj : null,
            fallbackPos: isPending ? ui._asPositionLikeForOrd(subj) : subj,
            lineObj: isPending ? data.line : data.posLine,
            isPending,
            origSide,
            oppSide,
            origPrice,
            lots,
            symbol,
            accountId: subj.account_id || (window.MT5API && window.MT5API.activeAccountId) || null,
            revStep: 'choose',
            revMode: null,
            status: 'idle',
            statusText: '',
            decimals: dec,
        };
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    async function executeReverseOrder(ui, pending) {
        if (!ui || !pending || pending.status === 'sending' || !window.TradingEngine) return;
        if (window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(pending.symbol || ui?.currentSymbol)) {
            const errMsg = 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.';
            pending.status = 'error';
            pending.statusText = errMsg;
            try { ui.showToast?.(errMsg, 'error'); } catch (_) {}
            renderCustomConfirmBar(ui, pending);
            return;
        }
        pending.status = 'sending';
        pending.statusText = 'Reversing…';
        renderCustomConfirmBar(ui, pending);
        try {
            const { isPending, ticket, accountId, oppSide, origPrice, lots, symbol, revMode, origSide } = pending;
            const cancelOrCloseRes = isPending
                ? (typeof window.TradingEngine.cancelOrder === 'function'
                    ? await window.TradingEngine.cancelOrder({ ticket, accountId })
                    : (window.PaperTrading && window.PaperTrading.cancelOrder(ticket)))
                : await window.TradingEngine.closePosition({ ticket, accountId });
            if (!cancelOrCloseRes || cancelOrCloseRes.success === false) {
                throw new Error((cancelOrCloseRes && (cancelOrCloseRes.error || cancelOrCloseRes.detail)) || (isPending ? 'Cancel failed' : 'Close failed'));
            }
            const isMarket = revMode === 'market';
            const kind = (!isMarket && typeof ui._resolveDraftOrderKind === 'function')
                ? ui._resolveDraftOrderKind(oppSide, origPrice, null, { forcePending: true })
                : null;
            const engOrdType = isMarket ? 'market' : ((kind && kind.engineOrderType) || 'exact_limit');
            const shortT = String(ticket || '').slice(-4);
            const placeRes = await window.TradingEngine.placeOrder({
                symbol,
                accountId,
                type: oppSide,
                orderType: engOrdType,
                exactLimit: !isMarket && engOrdType === 'exact_limit',
                lots,
                price: isMarket ? 0 : origPrice,
                sl: 0,
                tp: 0,
                isReverse: true,
                comment: isMarket ? `TV Rev Mkt #${shortT}` : `TV Rev Exact #${shortT}`,
            });
            if (!placeRes || placeRes.success === false) {
                throw new Error((placeRes && (placeRes.error || placeRes.detail)) || 'Opposite order failed');
            }
            if (typeof ui.logActivity === 'function') {
                ui.logActivity('Reverse Order', `#${shortT} ${origSide}→${oppSide} ${isMarket ? '@ Market' : `@ ${Number(origPrice).toFixed(pending.decimals || 2)}`}`);
            }
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            if (ui._pendingTargetConfirm === pending) {
                pending.status = 'done';
                pending.statusText = '✓ Reversed';
                renderCustomConfirmBar(ui, pending);
                ui._confirmAutoHideTimer = setTimeout(() => {
                    if (ui._pendingTargetConfirm === pending && typeof ui._dismissTargetConfirmBar === 'function') {
                        ui._dismissTargetConfirmBar({ revert: false });
                    }
                }, 1100);
            }
        } catch (err) {
            if (ui._pendingTargetConfirm === pending) {
                pending.status = 'error';
                pending.statusText = String((err && err.message) || err || 'Reverse failed');
                renderCustomConfirmBar(ui, pending);
            }
        }
    }

    function initClusterDragSession(ui, session) {
        if (!ui || !session || !session.pos) return;
        const b = (ui._getActiveClusterBundle ? ui._getActiveClusterBundle(session.pos.ticket, 'pos') : null)
            || _findLiveClusterForTicket(ui, session.pos.ticket, null, 'pos');
        if (b && b.count > 1) {
            session.clusterBundle = b;
            let sumPx = 0, cntPx = 0;
            for (const m of b.members) {
                const mp = (m && m.pos) || {};
                const px = Number(mp.open_price || 0);
                if (px > 0) { sumPx += px; cntPx++; }
            }
            session.clusterAvgPrice = cntPx > 0 ? (sumPx / cntPx) : Number(session.pos.open_price || 0);
        }
    }

    function _estimateHybridPoolCreatePnl(ui, pend, targetPrice) {
        const px = Number(targetPrice || 0);
        if (!ui || !pend || !(px > 0) || typeof ui._estimatePositionPnlAtPrice !== 'function') return 0;
        const allocLots = Math.max(0, Number(pend.hybridPoolLots || 0));
        if (!(allocLots > 1e-6)) return 0;
        const refPos = pend.fallbackPos || (pend.data && pend.data.pos);
        const sym = (refPos && refPos.symbol) || ui.currentSymbol || '';
        const cleanSym = String(sym).split(':').pop().toUpperCase().trim();
        const role = pend.isTpEdit ? 'tp' : 'sl';
        let symPos = Array.isArray(pend.hybridPoolSymPos) && pend.hybridPoolSymPos.length
            ? pend.hybridPoolSymPos
            : (Array.isArray(ui.positions) ? ui.positions : []).filter(p => p && Number(p.lots || 0) > 1e-6 && String(p.symbol || '').split(':').pop().toUpperCase().trim() === cleanSym);
        if (symPos.length === 0 && refPos) symPos = [refPos];
        const sorted = symPos.slice().sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        let skipLots = 0;
        try {
            const sum = window.TradingEngine?.getExitPoolSummary?.(sym, refPos?.account_id);
            const entries = Array.isArray(sum?.[role]?.entries) ? sum[role].entries : [];
            skipLots = entries.filter(m => m && m.isPoolExit !== false).reduce((s, m) => s + Number(m.lots || 0), 0);
        } catch (_) {}
        let remNeed = allocLots;
        let totalPnl = 0;
        for (const p of sorted) {
            if (!(remNeed > 1e-6)) break;
            let avail = Number(p.lots || 0);
            if (skipLots > 1e-6) {
                const takeSkip = Math.min(avail, skipLots);
                avail -= takeSkip;
                skipLots -= takeSkip;
            }
            if (!(avail > 1e-6)) continue;
            const take = Math.min(avail, remNeed);
            totalPnl += Number(ui._estimatePositionPnlAtPrice({ ...p, lots: take }, px) || 0);
            remNeed -= take;
        }
        if (remNeed > 1e-6 && refPos) {
            totalPnl += Number(ui._estimatePositionPnlAtPrice({ ...refPos, lots: remNeed }, px) || 0);
        }
        return totalPnl;
    }

    function resolveClusterBundleForEdit(ui, ticket, reqRole, rawBundle) {
        if (!ui || ticket == null) return null;
        const tStr = String(ticket);
        const dragSess = ui._posDragSession;
        const pend = ui._pendingTargetConfirm;
        if (pend && pend.hybridPoolCreate && String(pend.ticket) === tStr && !(pend.nextPrice === 0)) {
            const isDynPend = Boolean(pend.slMode === 'dyn' || pend.actionType === 'modify_dyn_sl');
            const matchesPoolRole = Boolean(
                (pend.isTpEdit && reqRole === 'tp')
                || (!pend.isTpEdit && isDynPend && (reqRole === 'dyn' || reqRole === 'sl'))
                || (!pend.isTpEdit && !isDynPend && reqRole === 'sl')
            );
            if (matchesPoolRole) {
                const effLots = Math.max(1e-6, Math.round(Number(pend.hybridPoolLots || (pend.fallbackPos && pend.fallbackPos.lots) || 1) * 1e6) / 1e6);
                const isBuyPos = String((pend.fallbackPos && pend.fallbackPos.type) || 'BUY').toUpperCase().includes('BUY');
                return {
                    isHybridPoolCreateBundle: true,
                    key: pend.key || `hybrid_pool:${reqRole}`,
                    role: reqRole,
                    leaderTicket: pend.ticket,
                    leaderRole: reqRole,
                    isBuy: isBuyPos,
                    isMixed: false,
                    buyLots: isBuyPos ? effLots : 0,
                    sellLots: isBuyPos ? 0 : effLots,
                    totalLots: effLots,
                    lots: effLots,
                    pos: pend.fallbackPos,
                    pending: pend
                };
            }
        }
        const activeCl = (dragSess && dragSess.clusterBundle && String(dragSess.pos?.ticket) === tStr && dragSess.clusterBundle)
            || (pend && pend.clusterBundle && String(pend.ticket) === tStr && pend.clusterBundle)
            || null;
        if (!activeCl || String(activeCl.leaderTicket) !== tStr) return null;
        const matchesRole = Boolean(
            reqRole === 'pos'
            || (dragSess && dragSess.clusterBundle === activeCl && dragSess.activeTargetType === reqRole)
            || (pend && pend.clusterBundle === activeCl && (pend.field === reqRole || (reqRole === 'tp' && pend.isTpEdit) || (reqRole === 'dyn' && pend.field === 'dyn_sl')))
        );
        if (!matchesRole) return null;
        if (rawBundle && String(rawBundle.leaderTicket) === tStr && String(rawBundle.leaderRole || rawBundle.role || 'pos') === String(reqRole)) {
            return rawBundle;
        }
        return activeCl;
    }

    function formatActiveClusterTargetText(ui, pos, data, targetType, targetPrice) {
        if (!ui || !pos) return null;
        const sess = ui._posDragSession;
        const pend = ui._pendingTargetConfirm;
        if (pend && pend.hybridPoolCreate && String(pend.ticket) === String(pos.ticket) && (pend.field === targetType || (targetType === 'tp' && pend.isTpEdit))) {
            const lots = Math.round(Number(pend.hybridPoolLots || 0) * 1e6) / 1e6;
            const tot = _estimateHybridPoolCreatePnl(ui, pend, targetPrice);
            const pnlStr = typeof ui._fmtPnl === 'function' ? ui._fmtPnl(tot, targetType === 'tp') : `${tot >= 0 ? '+' : '-'}${Math.abs(tot).toFixed(2)}`;
            return `POOL ${targetType.toUpperCase()} · ${lots} (${pnlStr})`;
        }
        const b = (sess && sess.clusterBundle && String(sess.pos?.ticket) === String(pos.ticket) && sess.clusterBundle)
            || (pend && pend.clusterBundle && String(pend.ticket) === String(pos.ticket)
                && (pend.field === targetType || (targetType === 'tp' && pend.isTpEdit))
                && pend.clusterBundle)
            || null;
        if (!b) return null;
        return formatClusterDragPreview(ui, { pos, data, clusterBundle: b }, targetType, targetPrice);
    }

    function resolvePosLineDragHit(ui, visiblePosEntries, targetPaneState, localX, localY) {
        if (!ui || !Array.isArray(visiblePosEntries) || !visiblePosEntries.length) return null;
        for (const data of visiblePosEntries) {
            const m = ui._getLineCanvasHitMetrics(data.posLine);
            if (!m || !m.cache) continue;
            if (targetPaneState && m.pane && targetPaneState !== m.pane) continue;
            const c = m.cache;
            if (localY >= c.top - 5 && localY <= c.bottom + 5
                && Number.isFinite(c.left) && Number.isFinite(c.right)
                && localX >= c.left - 6 && localX <= c.right + 6
                && !ui._isPointInCardActionButtons(c, localX)) {
                return data;
            }
        }
        if (typeof ui._getAllChartGroupEntries === 'function') {
            for (const [, gData] of ui._getAllChartGroupEntries()) {
                if (!gData || gData.destroyed) continue;
                for (const ad of [gData.tpLine, gData.slLine, gData.dynSlLine, gData.line]) {
                    if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                    const am = ui._getLineCanvasHitMetrics(ad);
                    if (!am || (targetPaneState && am.pane && targetPaneState !== am.pane)) continue;
                    const ac = am.cache;
                    if (ac && Number.isFinite(ac.top) && Number.isFinite(ac.bottom) && localY >= ac.top - 5 && localY <= ac.bottom + 5
                        && Number.isFinite(ac.left) && Number.isFinite(ac.right) && localX >= ac.left - 6 && localX <= ac.right + 6) {
                        return null;
                    }
                    if (Number.isFinite(am.y) && Math.abs(localY - am.y) <= 4.5) return null;
                }
            }
        }
        let bestBare = null;
        let bestDist = 4.5;
        for (const data of visiblePosEntries) {
            const m = ui._getLineCanvasHitMetrics(data.posLine);
            if (!m || !Number.isFinite(m.y)) continue;
            if (targetPaneState && m.pane && targetPaneState !== m.pane) continue;
            const d = Math.abs(localY - m.y);
            if (d <= bestDist) {
                bestDist = d;
                bestBare = data;
            }
        }
        return bestBare;
    }

    function formatClusterDragPreview(ui, session, targetType, rounded) {
        if (!ui || !session) return null;
        const sym = session.pos?.symbol || ui.currentSymbol;
        if ((targetType === 'tp' || targetType === 'sl') && window.TradingEngine?.isHybridMode?.(sym) && typeof window.TradingEngine.getExitPoolSummary === 'function') {
            const sum = window.TradingEngine.getExitPoolSummary(sym, session.pos?.account_id);
            const freeLots = Number(sum?.[targetType]?.remainingFreeLots || 0);
            if (!(freeLots > 1e-6)) {
                return `All ${targetType.toUpperCase()} set · Drop to Split`;
            }
            const refPos = session.pos ? { ...session.pos, lots: freeLots } : null;
            const tot = (refPos && typeof ui._estimatePositionPnlAtPrice === 'function') ? Number(ui._estimatePositionPnlAtPrice(refPos, rounded) || 0) : 0;
            const pnlStr = typeof ui._fmtPnl === 'function' ? ui._fmtPnl(tot, true) : `${tot >= 0 ? '+' : '-'}${Math.abs(tot).toFixed(2)}`;
            return `POOL ${targetType.toUpperCase()} · ${freeLots} (${pnlStr})`;
        }
        if (!session.clusterBundle) return null;
        const b = session.clusterBundle;
        if (b.isMixed) {
            const entryAvg = Number(session.clusterAvgPrice || session.pos.open_price || 0);
            const above = rounded >= entryAvg;
            return `×${b.count} ${above ? 'Buy TP / Sell SL' : 'Buy SL / Sell TP'}`;
        }
        const tot = sumClusterTargetPnl(ui, b, targetType, rounded);
        const pnlStr = typeof ui._fmtPnl === 'function'
            ? ui._fmtPnl(tot, true)
            : `${(targetType === 'tp' ? tot >= 0 : tot > 0.004) ? '+' : '-'}$${Math.abs(tot).toFixed(2)}`;
        return `×${b.count} ${targetType.toUpperCase()} ${pnlStr}`;
    }

    function _queueHybridPoolCreateConfirm(ui, curPos, data, targetType, targetPrice, opts = {}) {
        const isTpEdit = targetType === 'tp';
        const useDyn = Boolean(opts.useDyn && !isTpEdit);
        const role = isTpEdit ? 'tp' : 'sl';
        const sym = curPos.symbol || ui.currentSymbol;
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(sym) : 2;
        const rounded = (typeof ui._roundTargetPrice === 'function' && targetPrice > 0) ? ui._roundTargetPrice(targetPrice, sym) : Number(Number(targetPrice || 0).toFixed(dec));
        const sum = typeof window.TradingEngine?.getExitPoolSummary === 'function'
            ? window.TradingEngine.getExitPoolSummary(sym, curPos.account_id)
            : null;
        const roleSum = sum && sum[role] ? sum[role] : null;
        const freeLots = roleSum ? Number(roleSum.remainingFreeLots || 0) : Number(curPos.lots || 0);
        if (!(freeLots > 1e-6)) {
            if (opts.revertSession && typeof ui._revertBranchDuringPosDrag === 'function') {
                ui._revertBranchDuringPosDrag(opts.revertSession, targetType);
            }
            const firstEntry = roleSum && Array.isArray(roleSum.entries) && roleSum.entries[0] ? roleSum.entries[0] : null;
            if (firstEntry && window.TVDraftOrderModes?.openHybridManageMergedTarget) {
                window.FyersAPI?.showToast?.(`All ${role.toUpperCase()} qty allocated (${sum.totalOpenLots}). Split or adjust an existing exit.`, 'info');
                window.TVDraftOrderModes.openHybridManageMergedTarget(ui, firstEntry, null, { openSplit: true, seedSplitPrice: rounded });
                return true;
            }
            window.FyersAPI?.showToast?.(`All ${role.toUpperCase()} qty already allocated.`, 'warning');
            return true;
        }
        const defTf = typeof ui._getDefaultDynamicSlTimeframe === 'function' ? ui._getDefaultDynamicSlTimeframe(curPos) : { timeframe: '15', source: 'chart' };
        const initStealth = typeof ui._resolveInitialPendingStealth === 'function' ? ui._resolveInitialPendingStealth(curPos, role) : false;
        const resolvedHard = (!isTpEdit && rounded > 0 && typeof ui._resolveSafetyHardSlForDyn === 'function')
            ? ui._resolveSafetyHardSlForDyn(curPos, rounded, null)
            : 0;
        if (ui._confirmAutoHideTimer) { clearTimeout(ui._confirmAutoHideTimer); ui._confirmAutoHideTimer = null; }
        if (data && !data.destroyed) {
            if (useDyn) {
                data.pendingDynSlCancel = false;
                data.pendingDynSlPrice = rounded;
                data.pendingSlCancel = false;
                data.pendingSlPrice = resolvedHard > 0 ? resolvedHard : null;
            } else if (isTpEdit) {
                data.pendingTpCancel = false;
                data.pendingTpPrice = rounded;
            } else {
                data.pendingDynSlCancel = false;
                data.pendingDynSlPrice = null;
                data.pendingSlCancel = false;
                data.pendingSlPrice = rounded;
            }
        }
        const initLineObj = data
            ? (useDyn ? (data.dynSlLine || null) : (isTpEdit ? (data.tpLine || null) : (data.slLine || null)))
            : null;
        const symCleanH = String(sym).split(':').pop().toUpperCase().trim();
        const fifoPos = (Array.isArray(ui.positions) ? ui.positions : [])
            .filter(p => p && Number(p.lots || 0) > 1e-6 && String(p.symbol || '').split(':').pop().toUpperCase().trim() === symCleanH)
            .sort((a, b) => Number(a.open_ts || 0) - Number(b.open_ts || 0) || Number(a.ticket || 0) - Number(b.ticket || 0));
        ui._pendingTargetConfirm = {
            actionType: useDyn ? 'modify_dyn_sl' : 'modify_target',
            _openedAt: Date.now(),
            key: `hybrid_pool:${useDyn ? 'dyn_sl' : role}:${rounded}`,
            ticket: curPos.ticket,
            data,
            fallbackPos: curPos,
            lineObj: initLineObj,
            field: useDyn ? 'dyn_sl' : role,
            isTpEdit,
            hybridPoolCreate: true,
            hybridPoolLots: freeLots,
            hybridPoolMaxLots: freeLots,
            hybridPoolSymPos: fifoPos,
            prevPrice: 0,
            nextPrice: rounded,
            hideTarget: initStealth,
            mode: opts.mode || 'confirm',
            status: 'idle',
            statusText: '',
            isDraft: true,
            decimals: dec,
            slMode: useDyn ? 'dyn' : 'hard',
            dynStealth: initStealth,
            dynTf: defTf.timeframe,
            dynTfSource: defTf.source,
            dynExitMode: 'market',
            dynExitPreset: 'last_candle_close',
            dynExitPrice: 0,
            dynWickTrail: true,
            dynHardSl: resolvedHard,
            _hardSlUserEdited: false
        };
        stopDragPriceRange(ui);
        if (useDyn && typeof ui._syncDynSlConfirmChartLines === 'function') {
            ui._syncDynSlConfirmChartLines(ui._pendingTargetConfirm);
        } else if (typeof ui.syncNativeChartLines === 'function') {
            ui.syncNativeChartLines();
        }
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    function finishClusterDragSession(ui, session, targetType, targetPrice) {
        if (!ui || !session) return false;
        const dragSym = session.pos?.symbol || ui.currentSymbol;
        if ((targetType === 'tp' || targetType === 'sl') && window.TradingEngine?.isHybridMode?.(dragSym)) {
            const leadPos = session.data?.pos || session.pos;
            if (leadPos) {
                return _queueHybridPoolCreateConfirm(ui, leadPos, session.data, targetType, targetPrice, {
                    mode: 'confirm',
                    revertSession: session
                });
            }
        }
        if (!session.clusterBundle || session.clusterBundle.count < 2) return false;
        const b = session.clusterBundle;
        const activeLine = targetType === 'tp' ? session.data.tpLine : session.data.slLine;
        const entryAvg = Number(session.clusterAvgPrice || session.pos.open_price || 0);
        if (!b.isMixed) {
            const scoped = {
                ...b,
                role: targetType,
                key: `${b.key}:${targetType}`,
                members: (b.members || []).map(m => (m ? { ...m, role: targetType } : m))
            };
            if (targetType === 'tp') {
                session.data.pendingTpCancel = false;
                session.data.pendingTpPrice = targetPrice;
            } else if (targetType === 'sl') {
                session.data.pendingSlCancel = false;
                session.data.pendingSlPrice = targetPrice;
            }
            if (activeLine) {
                const previewTxt = formatClusterDragPreview(ui, session, targetType, targetPrice);
                if (previewTxt) {
                    try { activeLine.setText(previewTxt); } catch (_) {}
                }
            }
            queueClusterActionConfirm(ui, scoped, targetPrice, activeLine || null, { forceOpen: true });
            return true;
        }
        // Mixed Buy/Sell cluster: revert single-leader preview branch while user picks Buy vs Sell action
        if (typeof ui._revertBranchDuringPosDrag === 'function') {
            ui._revertBranchDuringPosDrag(session, targetType);
        }
        const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(session.pos.symbol || ui.currentSymbol) : 2;
        const isAbove = targetPrice >= entryAvg;
        ui._pendingTargetConfirm = {
            actionType: 'mixed_cluster_drag',
            _openedAt: Date.now(),
            key: `mixed_drag:${b.key}`,
            ticket: session.pos.ticket,
            data: session.data,
            fallbackPos: session.pos,
            lineObj: session.data.posLine,
            dragBundle: b,
            draggedPrice: targetPrice,
            buyRole: isAbove ? 'tp' : 'sl',
            sellRole: isAbove ? 'sl' : 'tp',
            decimals: dec,
            status: 'idle',
            statusText: '',
        };
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    async function _executeMixedClusterDragChoice(ui, pending, mode) {
        if (!ui || !pending || !pending.dragBundle || pending.status === 'sending' || !window.TradingEngine) return;
        const b = pending.dragBundle;
        const px = Number(pending.draggedPrice || 0);
        if (!(px > 0)) return;
        pending.status = 'sending';
        pending.statusText = 'Updating…';
        renderCustomConfirmBar(ui, pending);
        try {
            const targets = [];
            for (const m of b.members) {
                const md = m && m.data;
                const mp = (md && md.pos) ? md.pos : ((md && md.ord) ? ui._asPositionLikeForOrd(md.ord) : (m && m.pos));
                if (!mp) continue;
                const isBuy = m.isBuy != null ? Boolean(m.isBuy) : String(mp.type || 'BUY').toUpperCase().includes('BUY');
                if (mode === 'buy' && !isBuy) continue;
                if (mode === 'sell' && isBuy) continue;
                const role = isBuy ? pending.buyRole : pending.sellRole;
                targets.push({ md, mp, role });
            }
            await Promise.allSettled(targets.map(({ md, mp, role }) => {
                const rounded = ui._roundTargetPrice ? ui._roundTargetPrice(px, mp.symbol) : px;
                const patch = role === 'tp' ? { tp: rounded } : { sl: rounded };
                if (md && md.isPendingOrderData && md.ord && typeof window.TradingEngine.modifyOrder === 'function') {
                    return window.TradingEngine.modifyOrder({ ticket: md.ord.ticket, accountId: md.ord.account_id, ...patch });
                }
                return window.TradingEngine.modifyPosition({ ticket: mp.ticket, accountId: mp.account_id, ...patch });
            }));
            if (typeof ui.logActivity === 'function') ui.logActivity('Batch Target Set', `×${targets.length} @ ${px.toFixed(pending.decimals || 2)}`);
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            pending.status = 'done';
            pending.statusText = `✓ Updated ×${targets.length}`;
            renderCustomConfirmBar(ui, pending);
            ui._confirmAutoHideTimer = setTimeout(() => {
                if (ui._pendingTargetConfirm === pending && typeof ui._dismissTargetConfirmBar === 'function') {
                    ui._dismissTargetConfirmBar({ revert: false });
                }
            }, 900);
        } catch (err) {
            pending.status = 'error';
            pending.statusText = String((err && err.message) || err || 'Batch update failed');
            renderCustomConfirmBar(ui, pending);
        }
    }

    function isPendingCrossingMarket(ui, ordList, targetPrice, fallbackPrevPrice = 0) {
        const list = Array.isArray(ordList) ? ordList : (ordList ? [ordList] : []);
        const p = Number(targetPrice || 0);
        if (!ui || !(p > 0) || list.length === 0) return false;
        if (!(ui.currentBid > 0 || ui.currentAsk > 0) && typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
        const bid = Number(ui.currentBid || ui.lastLiveCandlePrice || 0);
        const ask = Number(ui.currentAsk || ui.lastLiveCandlePrice || 0);
        if (!(bid > 0) && !(ask > 0)) return false;
        for (const o of list) {
            if (!o) continue;
            const kindU = String(o.mt5_type || o.orderType || o.type || '').toUpperCase();
            const isBuy = kindU.includes('BUY');
            const ref = isBuy ? (ask || bid) : (bid || ask);
            if (!(ref > 0)) continue;
            let isStop = kindU.includes('STOP');
            if (!isStop && !kindU.includes('LIMIT')) {
                const origP = Number(o.price || fallbackPrevPrice || 0);
                if (origP > 0) isStop = isBuy ? (origP > ref) : (origP < ref);
            }
            if (isBuy && !isStop && p >= ref) return true; // BUY_LIMIT moved >= Ask
            if (isBuy && isStop && p <= ref) return true;  // BUY_STOP moved <= Ask
            if (!isBuy && !isStop && p <= ref) return true; // SELL_LIMIT moved <= Bid
            if (!isBuy && isStop && p >= ref) return true;  // SELL_STOP moved >= Bid
        }
        return false;
    }

    async function batchMovePendingOrders(ui, members, targetPrice) {
        const list = Array.isArray(members) ? members : [];
        if (!ui || list.length === 0 || !(targetPrice > 0)) return { okCount: 0, failMsg: '' };
        let okCount = 0;
        let failMsg = '';
        await _runConcurrentPool(list, 4, async (entry) => {
            const ord = (entry && entry.ord) || entry;
            if (!ord || ord.ticket == null) return;
            const sym = ord.symbol || ui.currentSymbol;
            const dec = ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2;
            const p = (ui._roundTargetPrice && ui._roundTargetPrice(targetPrice, sym)) || Number(Number(targetPrice).toFixed(dec));
            if (window.TradingEngine && typeof window.TradingEngine.modifyOrder === 'function') {
                const res = await window.TradingEngine.modifyOrder({ ticket: ord.ticket, price: p, accountId: ord.account_id });
                if (res && res.success === false) {
                    if (!failMsg) failMsg = res.error || 'Rejected';
                } else {
                    okCount++;
                }
            } else if (window.PaperTrading && typeof window.PaperTrading.modifyOrder === 'function') {
                const res = window.PaperTrading.modifyOrder({ ticket: ord.ticket, price: p });
                if (res && res.success === false) {
                    if (!failMsg) failMsg = res.error || 'Rejected';
                } else {
                    okCount++;
                }
            }
        });
        return { okCount, failMsg };
    }

    function queuePendingBatchMoveConfirm(ui, { data, line, curOrd, members, prevPrice, nextPrice, decimals, isMarketCross = false }) {
        if (!ui || !curOrd) return false;
        const list = (Array.isArray(members) && members.length > 0) ? members : [curOrd];
        const sides = Array.from(new Set(list.map((o) => String((o && (o.type || o.mt5_type)) || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY')));
        const isSameSide = sides.length === 1 && list.length >= 2;
        const mergeSide = isSameSide ? sides[0] : null;
        const sym = curOrd.symbol || ui.currentSymbol;
        const rawSum = list.reduce((s, o) => s + (Number((o && o.lots) || 0)), 0);
        const sumLots = (typeof ui._snapLotsToSpec === 'function') ? ui._snapLotsToSpec(rawSum, sym) : Number(rawSum.toFixed(4));
        const key = `pend_batch_move:${curOrd.ticket}:${nextPrice}:${isMarketCross ? 1 : 0}`;
        const existingSame = ui._pendingTargetConfirm
            && ui._pendingTargetConfirm.actionType === 'pending_batch_move'
            && String(ui._pendingTargetConfirm.ticket) === String(curOrd.ticket)
            && ui._pendingTargetConfirm.status === 'idle';
        if (existingSame) {
            const p0 = Number(ui._pendingTargetConfirm.prevPrice || prevPrice || curOrd.price || 0);
            ui._pendingTargetConfirm.key = key;
            ui._pendingTargetConfirm.data = data;
            ui._pendingTargetConfirm.ord = curOrd;
            ui._pendingTargetConfirm.lineObj = line || (data && data.line) || ui._pendingTargetConfirm.lineObj;
            ui._pendingTargetConfirm.members = list;
            ui._pendingTargetConfirm.isMarketCross = Boolean(isMarketCross);
            ui._pendingTargetConfirm.prevPrice = p0;
            ui._pendingTargetConfirm.nextPrice = Number(nextPrice || 0);
            ui._pendingTargetConfirm.decimals = decimals || ui._pendingTargetConfirm.decimals || 2;
            if (line && nextPrice > 0) { try { line.setPrice(nextPrice); } catch (_) {} }
            if (data && nextPrice > 0) data.lastPrice = nextPrice;
            if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar({ skipFocus: true });
            return true;
        }
        if (ui._pendingTargetConfirm && ui._pendingTargetConfirm.key !== key && ui._pendingTargetConfirm.status === 'idle') {
            ui._dismissTargetConfirmBar({ revert: true });
        }
        ui._pendingTargetConfirm = {
            actionType: 'pending_batch_move',
            _openedAt: Date.now(),
            key,
            ticket: curOrd.ticket,
            data,
            ord: curOrd,
            fallbackPos: ui._asPositionLikeForOrd ? ui._asPositionLikeForOrd(curOrd) : curOrd,
            lineObj: line || (data && data.line) || null,
            members: list,
            isSameSide,
            mergeSide,
            sumLots,
            isMarketCross: Boolean(isMarketCross),
            batchStep: 'choose',
            prevPrice: Number(prevPrice || curOrd.price || 0),
            nextPrice: Number(nextPrice || 0),
            decimals: decimals || 2,
            status: 'idle',
            statusText: '',
            _onRevert: () => {
                const rstP = Number(prevPrice || curOrd.price || 0);
                if (line && rstP > 0) { try { line.setPrice(rstP); } catch (_) {} }
                if (data && rstP > 0) data.lastPrice = rstP;
                ui.syncNativeChartLines();
            },
        };
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    async function executePendingBatchMoveEach(ui, pending) {
        if (!ui || !pending || pending.status === 'sending') return;
        if (pending.isMarketCross) {
            return executePendingMarketCrossConfirm(ui, pending);
        }
        const list = Array.isArray(pending.members) ? pending.members : [pending.ord].filter(Boolean);
        pending.status = 'sending';
        pending.statusText = `Moving ×${list.length}…`;
        renderCustomConfirmBar(ui, pending);
        try {
            const res = await batchMovePendingOrders(ui, list, pending.nextPrice);
            if (res.okCount === 0 && res.failMsg) {
                throw new Error(res.failMsg);
            }
            if (pending.data) {
                pending.data.lastPrice = pending.nextPrice;
                if (pending.data.ord) pending.data.ord = { ...pending.data.ord, price: pending.nextPrice };
            }
            if (typeof ui.logActivity === 'function') ui.logActivity('Order Modified', `Pending ×${res.okCount} moved @ ${Number(pending.nextPrice).toFixed(pending.decimals || 2)}`);
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            pending.status = 'done';
            pending.statusText = `✓ Moved ×${res.okCount}`;
            renderCustomConfirmBar(ui, pending);
            setTimeout(() => {
                if (ui._pendingTargetConfirm === pending) ui._dismissTargetConfirmBar({ revert: false });
            }, 900);
        } catch (err) {
            pending.status = 'error';
            pending.statusText = String((err && err.message) || err || 'Batch move failed');
            if (pending.lineObj && pending.prevPrice > 0) {
                try { pending.lineObj.setPrice(pending.prevPrice); } catch (_) {}
                if (pending.data) pending.data.lastPrice = pending.prevPrice;
            }
            renderCustomConfirmBar(ui, pending);
        }
    }

    async function executePendingBatchMerge(ui, pending) {
        if (!ui || !pending || pending.status === 'sending') return;
        const list = Array.isArray(pending.members) ? pending.members : [];
        if (list.length < 2 || !pending.mergeSide) return;
        pending.status = 'sending';
        pending.statusText = `Merging ×${list.length} → 1…`;
        renderCustomConfirmBar(ui, pending);
        let cancelledCount = 0;
        let failMsg = '';
        try {
            const ord0 = list[0];
            const sym = (ord0 && ord0.symbol) || ui.currentSymbol;
            const dec = pending.decimals || (ui._getSymbolDecimals ? ui._getSymbolDecimals(sym) : 2);
            const targetPx = (ui._roundTargetPrice && ui._roundTargetPrice(pending.nextPrice, sym)) || Number(Number(pending.nextPrice).toFixed(dec));
            const accId = (ord0 && ord0.account_id) || (window.MT5API && window.MT5API.activeAccountId) || null;
            const commonNum = (vals) => {
                const nz = vals.map(Number).filter((v) => v > 0);
                if (!nz.length) return 0;
                return nz.every((v) => Math.abs(v - nz[0]) < 1e-6) ? nz[0] : 0;
            };
            const tpVal = commonNum(list.map((o) => o && o.tp));
            const slVal = commonNum(list.map((o) => o && o.sl));
            const hideTp = tpVal > 0 && list.some((o) => o && o.hide_tp);
            const hideSl = slVal > 0 && list.some((o) => o && o.hide_sl);

            await _runConcurrentPool(list, 4, async (ord) => {
                if (!ord || ord.ticket == null) return;
                if (window.TradingEngine && typeof window.TradingEngine.cancelOrder === 'function') {
                    const r = await window.TradingEngine.cancelOrder({ ticket: ord.ticket, accountId: ord.account_id || accId });
                    if (r && r.success === false) { if (!failMsg) failMsg = r.error || 'Cancel failed'; }
                    else cancelledCount++;
                } else if (window.PaperTrading && typeof window.PaperTrading.cancelOrder === 'function') {
                    const r = window.PaperTrading.cancelOrder(ord.ticket);
                    if (r && r.success === false) { if (!failMsg) failMsg = r.error || 'Cancel failed'; }
                    else cancelledCount++;
                }
            });
            if (cancelledCount === 0 && failMsg) {
                throw new Error(failMsg);
            }

            const isMkt = Boolean(pending.isMarketCross);
            const kind = (!isMkt && typeof ui._resolveDraftOrderKind === 'function')
                ? ui._resolveDraftOrderKind(pending.mergeSide, targetPx, pending.lineObj || null, { forcePending: true })
                : null;
            const engOrdType = isMkt ? 'market' : ((kind && kind.engineOrderType) || 'exact_limit');
            let placeRes = null;
            const payload = {
                symbol: sym,
                accountId: accId,
                type: pending.mergeSide,
                orderType: engOrdType,
                exactLimit: !isMkt && engOrdType === 'exact_limit',
                lots: pending.sumLots,
                price: isMkt ? 0 : targetPx,
                tp: tpVal,
                sl: slVal,
                hideTp,
                hideSl,
                comment: `TV Merge ×${cancelledCount}`,
            };
            if (window.TradingEngine && typeof window.TradingEngine.placeOrder === 'function') {
                placeRes = await window.TradingEngine.placeOrder(payload);
            } else if (window.PaperTrading && typeof window.PaperTrading.placeOrder === 'function') {
                placeRes = window.PaperTrading.placeOrder(payload);
            }
            if (!placeRes || placeRes.success === false) {
                throw new Error((placeRes && (placeRes.error || placeRes.detail)) || 'Consolidated order failed');
            }
            const tktTag = placeRes.ticket ? ` (#${placeRes.ticket})` : '';
            if (typeof ui.logActivity === 'function') {
                ui.logActivity(
                    isMkt ? 'Merged Execution' : 'Merged Order',
                    `${pending.mergeSide} ${pending.sumLots} ${sym} (merged ×${cancelledCount}) @ ${isMkt ? 'Mkt' : targetPx.toFixed(dec)}${tktTag}`
                );
            }
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            pending.status = 'done';
            pending.statusText = `✓ Merged ×${cancelledCount} → 1`;
            renderCustomConfirmBar(ui, pending);
            setTimeout(() => {
                if (ui._pendingTargetConfirm === pending) ui._dismissTargetConfirmBar({ revert: false });
            }, 1000);
        } catch (err) {
            pending.status = 'error';
            pending.statusText = String((err && err.message) || err || 'Merge failed');
            renderCustomConfirmBar(ui, pending);
        }
    }

    function queuePendingMarketCrossConfirm(ui, { data, line, curOrd, members, prevPrice, nextPrice, decimals }) {
        if (!ui || !curOrd) return false;
        const list = (Array.isArray(members) && members.length > 0) ? members : [curOrd];
        const key = `pend_mkt_cross:${curOrd.ticket}:${nextPrice}`;
        const existingSame = ui._pendingTargetConfirm
            && ui._pendingTargetConfirm.actionType === 'pending_market_exec'
            && String(ui._pendingTargetConfirm.ticket) === String(curOrd.ticket)
            && ui._pendingTargetConfirm.status === 'idle';
        if (existingSame) {
            const basePrev = Number(ui._pendingTargetConfirm.prevPrice || prevPrice || curOrd.price || 0);
            ui._pendingTargetConfirm.key = key;
            ui._pendingTargetConfirm.data = data;
            ui._pendingTargetConfirm.ord = curOrd;
            ui._pendingTargetConfirm.lineObj = line || (data && data.line) || ui._pendingTargetConfirm.lineObj;
            ui._pendingTargetConfirm.members = list;
            ui._pendingTargetConfirm.prevPrice = basePrev;
            ui._pendingTargetConfirm.nextPrice = Number(nextPrice || 0);
            ui._pendingTargetConfirm.decimals = decimals || ui._pendingTargetConfirm.decimals || 2;
            if (line && nextPrice > 0) { try { line.setPrice(nextPrice); } catch (_) {} }
            if (data && nextPrice > 0) data.lastPrice = nextPrice;
            if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar({ skipFocus: true });
            return true;
        }
        if (ui._pendingTargetConfirm && ui._pendingTargetConfirm.key !== key && ui._pendingTargetConfirm.status === 'idle') {
            ui._dismissTargetConfirmBar({ revert: true });
        }
        const rstPrev = Number((data && data._dragStartPrice) || prevPrice || curOrd.price || 0);
        ui._pendingTargetConfirm = {
            actionType: 'pending_market_exec',
            _openedAt: Date.now(),
            key,
            ticket: curOrd.ticket,
            data,
            ord: curOrd,
            fallbackPos: ui._asPositionLikeForOrd ? ui._asPositionLikeForOrd(curOrd) : curOrd,
            lineObj: line || (data && data.line) || null,
            members: list,
            prevPrice: rstPrev,
            nextPrice: Number(nextPrice || 0),
            decimals: decimals || 2,
            status: 'idle',
            statusText: '',
            _onRevert: () => {
                if (data) {
                    data._isEntryDragging = false;
                    data._dragStartPrice = 0;
                    data._dragCrossesMkt = false;
                    data.lastDirDraft = null;
                    data.lastType = null;
                    data.lastText = null;
                }
                if (line && rstPrev > 0) { try { line.setPrice(rstPrev); } catch (_) {} }
                if (data && rstPrev > 0) data.lastPrice = rstPrev;
                ui.syncNativeChartLines();
            },
        };
        if (typeof ui._renderTargetConfirmBar === 'function') ui._renderTargetConfirmBar();
        return true;
    }

    function updateLivePendingConfirmBar(ui, pending, nextPrice, crossesMkt = false) {
        if (!ui || !pending || pending.status !== 'idle') return false;
        const p = Number(nextPrice || 0);
        if (!(p > 0)) return false;
        pending.nextPrice = p;
        const dec = pending.decimals || 2;
        const pxStr = p.toFixed(dec);
        if (pending.actionType === 'pending_market_exec') {
            const bar = document.getElementById('tv-target-confirm-bar');
            if (!bar) return false;
            const pxEl = bar.querySelector('#tv-pmkt-px');
            const lblEl = bar.querySelector('#tv-pmkt-lbl');
            const goBtn = bar.querySelector('#tv-pmkt-go');
            const n = (Array.isArray(pending.members) && pending.members.length) || 1;
            const cntTag = n > 1 ? ` \u00d7${n}` : '';
            if (lblEl) {
                lblEl.style.color = crossesMkt ? '#d97706' : '#2962ff';
                lblEl.innerHTML = crossesMkt
                    ? `&#9889; Exec${cntTag} @ Mkt (<span id="tv-pmkt-px">~${pxStr}</span>)?`
                    : `Move${cntTag} Limit &#8594; <span id="tv-pmkt-px">${pxStr}</span>`;
            } else if (pxEl) {
                pxEl.textContent = crossesMkt ? `~${pxStr}` : pxStr;
            }
            if (goBtn) {
                goBtn.textContent = crossesMkt ? 'Confirm' : 'Move';
                goBtn.style.background = crossesMkt ? '#f23645' : '#2962ff';
            }
            if (bar.classList.contains('tv-confirm-compact')) {
                bar.setAttribute('data-mob-title', `${crossesMkt ? 'Execute Pending @ Mkt' : 'Move Pending Order'} \u00b7 ${pxStr}`);
            }
            return true;
        }
        if (pending.actionType === 'pending_batch_move') {
            pending.isMarketCross = Boolean(crossesMkt);
            const bar = document.getElementById('tv-target-confirm-bar');
            const pxEl = bar && bar.querySelector('#tv-pbm-px');
            const goBtn = bar && bar.querySelector('#tv-pbm-move');
            const n = (Array.isArray(pending.members) && pending.members.length) || 2;
            if (pxEl) pxEl.textContent = crossesMkt ? `\u26a1 \u00d7${n} @ Mkt (~${pxStr})` : pxStr;
            if (goBtn) goBtn.textContent = crossesMkt ? `Exec \u00d7${n}` : `Move \u00d7${n}`;
            return Boolean(bar);
        }
        return false;
    }

    function triggerSeedPendingTarget(ui, ticket, field) {
        if (!ui || ticket == null || (field !== 'tp' && field !== 'sl' && field !== 'dyn_sl')) return false;
        const entries = typeof ui._getAllChartGroupEntries === 'function' ? ui._getAllChartGroupEntries() : [];
        const pair = entries.find(([t, d]) => d && !d.destroyed && String(t) === String(ticket));
        const data = pair && pair[1];
        if (!data) return false;
        const curOrd = (data.isPendingOrderData && data.ord) ? data.ord : null;
        const curPos = !curOrd ? data.pos : null;
        const subj = curOrd || curPos;
        if (!subj) return false;
        const entryLine = data.line || data.posLine || null;
        const entryPx = Number((curOrd && curOrd.price) || (curPos && curPos.open_price) || 0);
        const effSl = typeof ui._getEffectiveTargetPrice === 'function' ? Number(ui._getEffectiveTargetPrice(subj, 'sl') || 0) : Number(subj.sl || 0);
        const effTp = typeof ui._getEffectiveTargetPrice === 'function' ? Number(ui._getEffectiveTargetPrice(subj, 'tp') || 0) : Number(subj.tp || 0);

        ui._touchHoverPinned = false;
        hideMobileOrderHud(ui);
        if (typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();

        if (field === 'dyn_sl') {
            const seedTrig = (effSl > 0)
                ? effSl
                : (typeof ui._computeQuickSeedPendingTargetPrice === 'function' ? ui._computeQuickSeedPendingTargetPrice(subj, 'sl', entryPx, effTp, entryLine) : 0);
            if (curPos && seedTrig > 0 && window.TradingEngine?.isHybridMode?.(curPos.symbol)) {
                return _queueHybridPoolCreateConfirm(ui, curPos, data, 'sl', seedTrig, { mode: 'edit', useDyn: true });
            }
            const opts = seedTrig > 0 ? { seedTriggerPrice: seedTrig } : {};
            if (curOrd && typeof ui._openPendingTargetPriceEditor === 'function') {
                ui._openPendingTargetPriceEditor(data, curOrd, 'dyn_sl', data.dynSlLine || null, opts);
                return true;
            }
            if (curPos && typeof ui._openTargetPriceEditor === 'function') {
                ui._openTargetPriceEditor(data, curPos, 'dyn_sl', data.dynSlLine || null, opts);
                return true;
            }
            return false;
        }

        const oppVal = field === 'tp' ? effSl : effTp;
        const seededPx = typeof ui._computeQuickSeedPendingTargetPrice === 'function'
            ? ui._computeQuickSeedPendingTargetPrice(subj, field, entryPx, oppVal, entryLine)
            : 0;
        if (!(seededPx > 0)) return false;
        if (curPos && window.TradingEngine?.isHybridMode?.(curPos.symbol)) {
            return _queueHybridPoolCreateConfirm(ui, curPos, data, field, seededPx, { mode: 'edit' });
        }
        const tgtAd = field === 'tp' ? (data.tpLine || null) : (data.slLine || null);
        const opts = { seedTargetPrice: seededPx };
        if (curOrd && typeof ui._openPendingTargetPriceEditor === 'function') {
            ui._openPendingTargetPriceEditor(data, curOrd, field, tgtAd, opts);
            return true;
        }
        if (curPos && typeof ui._openTargetPriceEditor === 'function') {
            ui._openTargetPriceEditor(data, curPos, field, tgtAd, opts);
            return true;
        }
        return false;
    }

    function enhanceHoverProjection(ui, el, hoverTarget) {
        if (!ui || !el || !hoverTarget || !hoverTarget.data || !hoverTarget.pos) return false;
        const { kind, data, pos } = hoverTarget;
        const ord = data.isPendingOrderData && data.ord ? data.ord : null;
        const livePos = (!ord && data.pos) ? data.pos : null;
        if ((!ord && (!livePos || (kind !== 'pos' && kind !== 'ord_hover'))) || (typeof ui._isDraftGroupEntry === 'function' && ui._isDraftGroupEntry(data))) {
            el.style.pointerEvents = 'none';
            return false;
        }
        const subj = ord || livePos;
        const needTp = ord ? !((typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(ord, 'tp') : Number(ord.tp || 0)) > 0) : !((typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(livePos, 'tp') : Number(livePos.tp || 0)) > 0);
        const needSl = ord ? !((typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(ord, 'sl') : Number(ord.sl || 0)) > 0) : !((typeof ui._getEffectiveTargetPrice === 'function' ? ui._getEffectiveTargetPrice(livePos, 'sl') : Number(livePos.sl || 0)) > 0);
        if (!needTp && !needSl) {
            el.style.pointerEvents = 'none';
            return false;
        }
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const hairC = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.10)';
        const chipBtn = (field, label, col) => `<button type="button" class="tv-hover-proj-seed tv-oui-icon-btn" data-seed="${field}" title="Add ${label.replace('+', '')} inline" style="height:16px;padding:0 5px;border:1px solid ${col}4a;border-radius:4px;background:${isDark ? `${col}20` : `${col}12`};color:${col};font-size:9.5px;font-weight:800;line-height:1;cursor:pointer;white-space:nowrap;flex-shrink:0;">${label}</button>`;
        const slCol = (window.TVOrderUI && window.TVOrderUI.COLORS.sl) || '#f97316';
        const tpCol = (window.TVOrderUI && window.TVOrderUI.COLORS.tp) || '#089981';
        const btnsHtml = `${needSl ? chipBtn('sl', '+SL', slCol) : ''}${needTp ? chipBtn('tp', '+TP', tpCol) : ''}`;
        if (!btnsHtml) {
            el.style.pointerEvents = 'none';
            return false;
        }
        el.style.pointerEvents = 'auto';
        el.insertAdjacentHTML('beforeend', `<span style="display:inline-flex;align-items:center;gap:3px;padding:0 3px 0 4px;margin-left:2px;border-left:1px solid ${hairC};flex-shrink:0;">${btnsHtml}</span>`);
        el.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
        el.onmouseenter = () => { ui._clearOrderHoverExit?.(); };
        el.onmouseleave = () => {
            if (ui._hoverProjLeaveTmr) clearTimeout(ui._hoverProjLeaveTmr);
            ui._hoverProjLeaveTmr = setTimeout(() => {
                ui._hoverProjLeaveTmr = null;
                if (!ui.isMouseOverChart && !shouldKeepHoverAlive(ui) && !ui._pendingTargetConfirm && !ui._isDraggingTargetLine) {
                    dismissClusterAndHover(ui);
                }
            }, 180);
        };
        el.querySelectorAll('.tv-hover-proj-seed').forEach((btn) => {
            btn.onmousedown = (ev) => { if (ev) { ev.preventDefault(); ev.stopPropagation(); } };
            btn.onclick = (ev) => {
                if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                const f = btn.getAttribute('data-seed');
                triggerSeedPendingTarget(ui, subj.ticket || pos.ticket, f);
            };
        });
        return true;
    }

    async function executePendingMarketCrossConfirm(ui, pending) {
        if (!ui || !pending || pending.status === 'sending') return;
        const list = Array.isArray(pending.members) ? pending.members : [pending.ord].filter(Boolean);
        const sym0 = (list[0] && list[0].symbol) || ui.currentSymbol;
        const dec0 = pending.decimals || (ui._getSymbolDecimals ? ui._getSymbolDecimals(sym0) : 2);
        const liveTargetPx = (ui._roundTargetPrice && ui._roundTargetPrice(pending.nextPrice, sym0)) || Number(Number(pending.nextPrice || 0).toFixed(dec0));
        const stillCrossesMkt = isPendingCrossingMarket(ui, list, liveTargetPx, pending.prevPrice || 0);
        pending.status = 'sending';
        pending.statusText = stillCrossesMkt
            ? `Executing ${list.length > 1 ? `×${list.length} ` : ''}at Market…`
            : `Updating Limit${list.length > 1 ? ` ×${list.length}` : ''}…`;
        renderCustomConfirmBar(ui, pending);
        let okCount = 0;
        let failMsg = '';
        try {
            await _runConcurrentPool(list, 4, async (ord) => {
                if (!ord) return;
                const sym = ord.symbol || ui.currentSymbol;
                const side = String(ord.type || ord.mt5_type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                const p = (ui._roundTargetPrice && ui._roundTargetPrice(pending.nextPrice, sym)) || pending.nextPrice;
                if (window.TradingEngine) {
                    let moved = false;
                    if (typeof window.TradingEngine.modifyOrder === 'function') {
                        const res = await window.TradingEngine.modifyOrder({ ticket: ord.ticket, price: p, accountId: ord.account_id });
                        if (!res || res.success !== false) {
                            try { ord.price = p; } catch (_) {}
                            if (pending.data && String(ord.ticket) === String(pending.ticket)) {
                                pending.data._isEntryDragging = false;
                                pending.data._dragStartPrice = 0;
                                pending.data._dragCrossesMkt = false;
                                pending.data.lastDirDraft = null;
                                pending.data.lastType = null;
                                pending.data.lastText = null;
                                pending.data.lastPrice = p;
                                if (pending.data.ord) pending.data.ord = { ...pending.data.ord, price: p };
                                if (pending.lineObj) { try { pending.lineObj.setPrice(p); } catch (_) {} }
                            }
                            moved = true;
                            okCount++;
                        } else if (
                            stillCrossesMkt &&
                            /10016|invalid\s*stops?|price|market|cross|limit|stop/i.test(String(res.error || '')) &&
                            typeof window.TradingEngine.placeOrder === 'function' &&
                            typeof window.TradingEngine.cancelOrder === 'function'
                        ) {
                            const placeRes = await window.TradingEngine.placeOrder({
                                symbol: sym,
                                orderType: 'market',
                                side,
                                lots: Number(ord.lots || 0.01),
                                tp: Number(ord.tp || 0),
                                sl: Number(ord.sl || 0),
                                hideTp: Boolean(ord.hide_tp),
                                hideSl: Boolean(ord.hide_sl),
                                accountId: ord.account_id
                            });
                            if (!placeRes || placeRes.success !== false) {
                                await window.TradingEngine.cancelOrder({ ticket: ord.ticket, accountId: ord.account_id });
                                moved = true;
                                okCount++;
                            } else if (!failMsg) {
                                failMsg = placeRes.error || 'Market execution failed';
                            }
                        } else if (!failMsg) {
                            failMsg = res.error || 'Modify rejected';
                        }
                    }
                    return moved;
                } else if (window.PaperTrading && typeof window.PaperTrading.modifyOrder === 'function') {
                    const res = window.PaperTrading.modifyOrder({ ticket: ord.ticket, price: p });
                    if (!res || res.success !== false) {
                        try { ord.price = p; } catch (_) {}
                        if (pending.data && String(ord.ticket) === String(pending.ticket)) {
                            pending.data._isEntryDragging = false;
                            pending.data._dragStartPrice = 0;
                            pending.data._dragCrossesMkt = false;
                            pending.data.lastDirDraft = null;
                            pending.data.lastType = null;
                            pending.data.lastText = null;
                            pending.data.lastPrice = p;
                            if (pending.data.ord) pending.data.ord = { ...pending.data.ord, price: p };
                            if (pending.lineObj) { try { pending.lineObj.setPrice(p); } catch (_) {} }
                        }
                        okCount++;
                    } else if (!failMsg) failMsg = res.error || 'Rejected';
                }
            });
            if (okCount === 0 && failMsg) {
                pending.status = 'error';
                pending.statusText = failMsg;
                if (pending.lineObj && pending.prevPrice > 0) {
                    try { pending.lineObj.setPrice(pending.prevPrice); } catch (_) {}
                    if (pending.data) pending.data.lastPrice = pending.prevPrice;
                }
                renderCustomConfirmBar(ui, pending);
                return;
            }
            if (typeof ui.logActivity === 'function') ui.logActivity('Pending Market Trigger', `${list.length > 1 ? `×${okCount}` : `#${pending.ticket}`} @ Mkt`);
            if (typeof ui.syncNativeChartLines === 'function') ui.syncNativeChartLines();
            if (ui.isBottomPanelOpen && typeof ui.renderBottomTradingPanel === 'function') ui.renderBottomTradingPanel();
            pending.status = 'done';
            pending.statusText = `✓ Executed${list.length > 1 ? ` ×${okCount}` : ''}`;
            renderCustomConfirmBar(ui, pending);
            setTimeout(() => {
                if (ui._pendingTargetConfirm === pending) ui._dismissTargetConfirmBar({ revert: false });
            }, 900);
        } catch (err) {
            pending.status = 'error';
            pending.statusText = String((err && err.message) || err);
            renderCustomConfirmBar(ui, pending);
        }
    }

    function renderCustomConfirmBar(ui, pending, renderOpts = {}) {
        if (!ui || !pending || (pending.actionType !== 'reverse_order' && pending.actionType !== 'mixed_cluster_drag' && pending.actionType !== 'pending_market_exec' && pending.actionType !== 'pending_batch_move' && pending.actionType !== 'pool_add_qty')) return false;
        if (ui._hoverProjectionSlot && typeof ui._hideLineHoverProjection === 'function') ui._hideLineHoverProjection();
        prepareClusterForConfirm(ui, pending);
        if (!ui._boundConfirmKeydown && typeof ui._handleTargetConfirmKeydown === 'function') {
            ui._boundConfirmKeydown = (e) => ui._handleTargetConfirmKeydown(e);
            document.addEventListener('keydown', ui._boundConfirmKeydown, true);
        }
        let bar = document.getElementById('tv-target-confirm-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'tv-target-confirm-bar';
            bar.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
            document.body.appendChild(bar);
        }
        let actionsEl = document.getElementById('tv-target-confirm-actions');
        if (!actionsEl) {
            actionsEl = document.createElement('div');
            actionsEl.id = 'tv-target-confirm-actions';
            actionsEl.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
            document.body.appendChild(actionsEl);
        }
        ensureConfirmCardCss();
        const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
        const bgCol = isDark ? '#1e222d' : '#ffffff';
        const txtCol = isDark ? '#d1d4dc' : '#131722';
        const mutedCol = isDark ? '#787b86' : '#6a6d78';
        const accentCol = pending.status === 'done' ? '#089981' : (pending.status === 'error' ? '#f23645' : '#2962ff');
        if (bar.dataset) {
            bar.dataset.borderColor = accentCol;
            bar.dataset.outerBorderColor = accentCol;
            bar.dataset.bgColor = bgCol;
            bar.dataset.theme = isDark ? 'dark' : 'light';
        }
        const baseCss = `position:fixed;bottom:52px;left:50%;transform:translateX(-50%);z-index:10062;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 6px;background:${bgCol};border:1px solid ${accentCol};border-radius:4px;box-shadow:${isDark ? '0 2px 10px rgba(0,0,0,0.38)' : '0 2px 8px rgba(19,23,34,0.10)'};color:${txtCol};font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,Ubuntu,sans-serif;font-size:11px;line-height:1;white-space:nowrap;max-width:calc(100vw - 16px);box-sizing:border-box;overflow:hidden;`;
        bar.style.cssText = baseCss;
        actionsEl.style.display = 'none';
        const btnSt = (col, fill = false) => `height:17px;padding:0 5px;border:${fill ? 'none' : `1px solid ${col}66`};border-radius:3px;background:${fill ? col : `${col}14`};color:${fill ? '#fff' : col};font-size:10px;font-weight:700;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;`;
        const _ouiBar = window.TVOrderUI;
        const _cCheckIco = (_ouiBar && _ouiBar.ICONS && _ouiBar.ICONS.check) || '';
        const _cUndoIco = (_ouiBar && _ouiBar.ICONS && _ouiBar.ICONS.undo) || '&#10005;';
        const _cRevIco = (_ouiBar && _ouiBar.ICONS && _ouiBar.ICONS.reverse) || '&#8644;';
        const placeInlineOrDock = () => {
            applyConfirmCardExpandSlot(ui, pending, bar, actionsEl, { isErr: pending.status === 'error' });
            if (typeof ui._positionTargetConfirmBar === 'function') ui._positionTargetConfirmBar(bar, pending);
            if (typeof ui._startConfirmAnchorTracker === 'function') ui._startConfirmAnchorTracker();
            refreshOrderGroupHighlight(ui);
        };

        if (pending.status === 'sending' || pending.status === 'done' || pending.status === 'error') {
            bar.innerHTML = `<span style="font-weight:700;color:${accentCol};padding:0 2px;">${pending.statusText || 'Updating…'}</span>${pending.status === 'error' ? `<button id="tv-custom-cancel" type="button" style="${btnSt(mutedCol)}">${_cUndoIco}<span>Dismiss</span></button>` : ''}`;
            const bC = bar.querySelector('#tv-custom-cancel');
            if (bC) bC.onclick = () => ui._dismissTargetConfirmBar({ revert: false });
            placeInlineOrDock();
            return true;
        }

        if (pending.actionType === 'reverse_order') {
            if (typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
            const dec = pending.decimals || 2;
            const oppMktPx = pending.oppSide === 'BUY' ? Number(ui.currentAsk || ui.currentBid || pending.origPrice) : Number(ui.currentBid || ui.currentAsk || pending.origPrice);
            const oppCol = pending.oppSide === 'BUY' ? '#2962ff' : '#f23645';
            const pxStr = Number(pending.origPrice || 0).toFixed(dec);
            const mktStr = Number(oppMktPx || 0).toFixed(dec);
            if (pending.revStep === 'choose') {
                bar.innerHTML = `
                    <span style="font-weight:800;color:${oppCol};display:inline-flex;align-items:center;gap:3px;">${_cRevIco}<span>${pending.oppSide}</span></span>
                    <button id="tv-rev-exact" type="button" style="${btnSt('#0d9488')}">@ ${pxStr}</button>
                    <button id="tv-rev-market" type="button" style="${btnSt(oppCol, true)}">Mkt ~${mktStr}</button>
                    <button id="tv-rev-cancel" type="button" title="Undo / Cancel" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
                `;
                bar.querySelector('#tv-rev-exact').onclick = () => { pending.revMode = 'exact'; pending.revStep = 'confirm'; renderCustomConfirmBar(ui, pending, renderOpts); };
                bar.querySelector('#tv-rev-market').onclick = () => { pending.revMode = 'market'; pending.revStep = 'confirm'; renderCustomConfirmBar(ui, pending, renderOpts); };
                bar.querySelector('#tv-rev-cancel').onclick = () => ui._dismissTargetConfirmBar({ revert: false });
            } else {
                const isMkt = pending.revMode === 'market';
                const kind = (!isMkt && typeof ui._resolveDraftOrderKind === 'function') ? ui._resolveDraftOrderKind(pending.oppSide, pending.origPrice, null, { forcePending: true }) : null;
                const ordLbl = isMkt ? `${pending.oppSide} Mkt ~${mktStr}` : `${(kind && kind.kindLabel) || `${pending.oppSide} LMT`} ${pxStr}`;
                bar.innerHTML = `
                    <span style="font-weight:700;color:${oppCol};display:inline-flex;align-items:center;gap:3px;">${_cRevIco}<span>${ordLbl}?</span></span>
                    <button id="tv-rev-back" type="button" style="${btnSt(mutedCol)}">&#8592;</button>
                    <button id="tv-rev-go" type="button" style="${btnSt('#f23645', true)}">${_cCheckIco}<span>Confirm</span></button>
                    <button id="tv-rev-cancel" type="button" title="Undo / Cancel" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
                `;
                bar.querySelector('#tv-rev-back').onclick = () => { pending.revStep = 'choose'; renderCustomConfirmBar(ui, pending, renderOpts); };
                bar.querySelector('#tv-rev-go').onclick = () => executeReverseOrder(ui, pending);
                bar.querySelector('#tv-rev-cancel').onclick = () => ui._dismissTargetConfirmBar({ revert: false });
            }
            placeInlineOrDock();
            return true;
        }

        if (pending.actionType === 'mixed_cluster_drag') {
            const b = pending.dragBundle;
            const pxStr = Number(pending.draggedPrice || 0).toFixed(pending.decimals || 2);
            const bLbl = `Buy ${pending.buyRole.toUpperCase()} &#215;${b.buyCount}`;
            const sLbl = `Sell ${pending.sellRole.toUpperCase()} &#215;${b.sellCount}`;
            bar.innerHTML = `
                <strong style="font-weight:800;color:${txtCol};font-variant-numeric:tabular-nums;">${pxStr}</strong>
                <button id="tv-mxd-buy" type="button" style="${btnSt('#2962ff')}">${bLbl}</button>
                <button id="tv-mxd-sell" type="button" style="${btnSt('#f23645')}">${sLbl}</button>
                <button id="tv-mxd-both" type="button" style="${btnSt('#089981', true)}">${_cCheckIco}<span>Both &#215;${b.count}</span></button>
                <button id="tv-mxd-cancel" type="button" title="Undo / Cancel" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
            `;
            bar.querySelector('#tv-mxd-buy').onclick = () => _executeMixedClusterDragChoice(ui, pending, 'buy');
            bar.querySelector('#tv-mxd-sell').onclick = () => _executeMixedClusterDragChoice(ui, pending, 'sell');
            bar.querySelector('#tv-mxd-both').onclick = () => _executeMixedClusterDragChoice(ui, pending, 'both');
            bar.querySelector('#tv-mxd-cancel').onclick = () => ui._dismissTargetConfirmBar({ revert: false });
            placeInlineOrDock();
            return true;
        }

        if (pending.actionType === 'pending_market_exec') {
            if (!(ui.currentBid > 0 || ui.currentAsk > 0) && typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
            const n = (Array.isArray(pending.members) && pending.members.length) || 1;
            const dec = pending.decimals || 2;
            const pxStr = Number(pending.nextPrice || 0).toFixed(dec);
            bar.innerHTML = `
                <span id="tv-pmkt-lbl" style="font-weight:800;color:#d97706;">&#9889; Exec${n > 1 ? ` &#215;${n}` : ''} @ Mkt (<span id="tv-pmkt-px">~${pxStr}</span>)?</span>
                <button id="tv-pmkt-go" type="button" style="${btnSt('#f23645', true)}">${_cCheckIco}<span>Confirm</span></button>
                <button id="tv-pmkt-cancel" type="button" title="Undo / Revert" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
            `;
            bar.querySelector('#tv-pmkt-go').onclick = () => executePendingMarketCrossConfirm(ui, pending);
            bar.querySelector('#tv-pmkt-cancel').onclick = () => {
                if (pending.lineObj && pending.prevPrice > 0) {
                    try { pending.lineObj.setPrice(pending.prevPrice); } catch (_) {}
                }
                if (pending.data && pending.prevPrice > 0) {
                    pending.data.lastPrice = pending.prevPrice;
                    pending.data._isEntryDragging = false;
                    pending.data._dragStartPrice = 0;
                    pending.data._dragCrossesMkt = false;
                    pending.data.lastDirDraft = null;
                    pending.data.lastType = null;
                    pending.data.lastText = null;
                }
                ui._dismissTargetConfirmBar({ revert: true });
            };
            placeInlineOrDock();
            return true;
        }
        if (pending.actionType === 'pending_batch_move') {
            if (!(ui.currentBid > 0 || ui.currentAsk > 0) && typeof ui.syncPricesWithChart === 'function') ui.syncPricesWithChart();
            const n = (Array.isArray(pending.members) && pending.members.length) || 2;
            const dec = pending.decimals || 2;
            const pxStr = Number(pending.nextPrice || 0).toFixed(dec);
            const sideSign = pending.mergeSide === 'SELL' ? '-' : '+';
            const sideCol = pending.mergeSide === 'SELL' ? '#f23645' : '#2962ff';
            const cancelToPrev = () => {
                if (pending.lineObj && pending.prevPrice > 0) {
                    try { pending.lineObj.setPrice(pending.prevPrice); } catch (_) {}
                }
                if (pending.data && pending.prevPrice > 0) {
                    pending.data.lastPrice = pending.prevPrice;
                }
                ui._dismissTargetConfirmBar({ revert: true });
            };
            if (pending.batchStep === 'confirm_merge' && pending.isSameSide) {
                bar.innerHTML = `
                    <span style="font-weight:800;color:#0d9488;">&#8853; Merge &#215;${n} &#8594; 1 (${sideSign}${pending.sumLots} @ ${pending.isMarketCross ? 'Mkt' : pxStr})?</span>
                    <button id="tv-pbm-back" type="button" style="${btnSt(mutedCol)}">&#8592;</button>
                    <button id="tv-pbm-merge-go" type="button" style="${btnSt('#0d9488', true)}">${_cCheckIco}<span>Confirm Merge</span></button>
                    <button id="tv-pbm-cancel" type="button" title="Undo / Revert" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
                `;
                bar.querySelector('#tv-pbm-back').onclick = () => { pending.batchStep = 'choose'; renderCustomConfirmBar(ui, pending, renderOpts); };
                bar.querySelector('#tv-pbm-merge-go').onclick = () => executePendingBatchMerge(ui, pending);
                bar.querySelector('#tv-pbm-cancel').onclick = cancelToPrev;
            } else {
                const hdrTxt = pending.isMarketCross
                    ? `<span id="tv-pbm-px" style="font-weight:800;color:#d97706;">&#9889; &#215;${n} @ Mkt (~${pxStr})</span>`
                    : `<strong id="tv-pbm-px" style="font-weight:800;color:${txtCol};font-variant-numeric:tabular-nums;">${pxStr}</strong>`;
                const moveBtnLbl = pending.isMarketCross ? `Exec &#215;${n}` : `Move &#215;${n}`;
                const mergeBtnHtml = pending.isSameSide
                    ? `<button id="tv-pbm-merge" type="button" style="${btnSt('#0d9488')}">&#8853; Merge &#8594; 1 (${sideSign}${pending.sumLots})</button>`
                    : '';
                bar.innerHTML = `
                    ${hdrTxt}
                    <button id="tv-pbm-move" type="button" style="${btnSt(pending.isMarketCross ? '#d97706' : sideCol, true)}">${_cCheckIco}<span>${moveBtnLbl}</span></button>
                    ${mergeBtnHtml}
                    <button id="tv-pbm-cancel" type="button" title="Undo / Revert" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
                `;
                bar.querySelector('#tv-pbm-move').onclick = () => executePendingBatchMoveEach(ui, pending);
                const mBtn = bar.querySelector('#tv-pbm-merge');
                if (mBtn) mBtn.onclick = () => { pending.batchStep = 'confirm_merge'; renderCustomConfirmBar(ui, pending, renderOpts); };
                bar.querySelector('#tv-pbm-cancel').onclick = cancelToPrev;
            }
            placeInlineOrDock();
            return true;
        }

        if (pending.actionType === 'pool_add_qty') {
            const mt = pending.mergedTarget || {};
            const freeLots = Math.max(0, Math.round(Number(pending.freeLots || 0) * 1e6) / 1e6);
            const curAdd = Math.min(freeLots, Math.max(0, Math.round(Number(pending.addLots || freeLots) * 1e6) / 1e6));
            const fmtQ = (q) => {
                const n = Math.round(Number(q || 0) * 1e6) / 1e6;
                return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
            };
            const snapQ = (v) => {
                const sn = (typeof ui._snapLotsToSpec === 'function')
                    ? Number(ui._snapLotsToSpec(v, pending.symbol) || 0)
                    : Math.round(Number(v || 0) * 1e6) / 1e6;
                return Math.min(freeLots, Math.max(0, Math.round(sn * 1e6) / 1e6));
            };
            const minStep = Math.min(freeLots, Number.isInteger(freeLots) ? 1 : (snapQ(freeLots / 2) || freeLots));
            const isAllSelected = Math.abs(curAdd - freeLots) < 1e-6;
            const roleTag = pending.isTpEdit ? 'TP' : 'SL';
            if (bar.dataset) {
                bar.dataset.borderColor = '#7c3aed';
                bar.dataset.outerBorderColor = '#7c3aed';
            }
            bar.style.borderColor = '#7c3aed';
            bar.setAttribute('data-mob-title', `Add +${fmtQ(freeLots)} to POOL ${roleTag} (${fmtQ(mt.lots)} active)`);

            const halfStepVal = (freeLots >= minStep * 2 - 1e-6) ? Math.min(freeLots, snapQ(freeLots / 2) || freeLots) : 0;
            bar.innerHTML = `
                <div id="tv-pa-qty-group" class="tv-seg-group">
                    <button id="tv-pa-dec" type="button" title="Decrease qty" style="padding:0 4px;border:none;background:transparent;color:${txtCol};font-size:11px;font-weight:800;cursor:pointer;">-</button>
                    <input id="tv-pa-qty" type="number" inputmode="decimal" step="${minStep > 0 ? minStep : 'any'}" min="${minStep > 0 ? minStep : 0}" max="${freeLots}" value="${curAdd}" title="Qty to add (max ${fmtQ(freeLots)})" style="color:${txtCol};font-weight:800;font-variant-numeric:tabular-nums;" />
                    <button id="tv-pa-inc" type="button" title="Increase qty" style="padding:0 4px;border:none;background:transparent;color:${txtCol};font-size:11px;font-weight:800;cursor:pointer;">+</button>
                </div>
                ${halfStepVal > 1e-6 && halfStepVal < freeLots - 1e-6 ? `<button id="tv-pa-half" type="button" title="Add half (${fmtQ(halfStepVal)})" style="${btnSt('#7c3aed', Math.abs(curAdd - halfStepVal) < 1e-6)}">${fmtQ(halfStepVal)}</button>` : ''}
                <button id="tv-pa-all" type="button" title="Select all ${fmtQ(freeLots)} free lots" style="${btnSt('#7c3aed', isAllSelected)}">All +${fmtQ(freeLots)}</button>
                <button id="tv-pa-go" type="button" title="Confirm add (+${fmtQ(curAdd)} -> ${fmtQ((mt.lots || 0) + curAdd)})" style="${btnSt('#089981', true)}">${_cCheckIco}</button>
                <button id="tv-pa-cancel" type="button" title="Cancel" style="${btnSt(mutedCol)}">${_cUndoIco}</button>
            `;

            const qtyIn = bar.querySelector('#tv-pa-qty');
            const halfBtn = bar.querySelector('#tv-pa-half');
            const allBtn = bar.querySelector('#tv-pa-all');
            const goBtn = bar.querySelector('#tv-pa-go');
            const cancelBtn = bar.querySelector('#tv-pa-cancel');
            const decBtn = bar.querySelector('#tv-pa-dec');
            const incBtn = bar.querySelector('#tv-pa-inc');

            const syncControls = (nextRaw) => {
                const val = Number(nextRaw || 0);
                const valid = val > 1e-6 && val <= freeLots + 1e-6;
                if (valid) pending.addLots = Math.round(val * 1e6) / 1e6;
                const onAll = valid && Math.abs(val - freeLots) < 1e-6;
                const onHalf = valid && halfStepVal > 1e-6 && Math.abs(val - halfStepVal) < 1e-6;
                if (halfBtn) {
                    halfBtn.style.background = onHalf ? '#7c3aed' : 'rgba(124,58,237,0.12)';
                    halfBtn.style.color = onHalf ? '#fff' : '#7c3aed';
                    halfBtn.style.border = onHalf ? 'none' : '1px solid rgba(124,58,237,0.4)';
                }
                if (allBtn) {
                    allBtn.style.background = onAll ? '#7c3aed' : 'rgba(124,58,237,0.12)';
                    allBtn.style.color = onAll ? '#fff' : '#7c3aed';
                    allBtn.style.border = onAll ? 'none' : '1px solid rgba(124,58,237,0.4)';
                }
                if (goBtn) {
                    goBtn.disabled = !valid;
                    goBtn.style.opacity = valid ? '1' : '0.45';
                    goBtn.title = valid ? `Confirm add (+${fmtQ(val)} -> ${fmtQ((mt.lots || 0) + val)})` : 'Enter valid quantity';
                }
            };

            const dismissCancel = () => {
                _clearPoolAddOutsideGuards();
                ui._dismissTargetConfirmBar?.({ revert: true });
            };

            const executeConfirm = async () => {
                const addQ = Math.min(freeLots, Math.max(0, Math.round(Number(qtyIn?.value ?? pending.addLots ?? 0) * 1e6) / 1e6));
                if (!(addQ > 1e-6)) return;
                const nextTotal = Math.round((Number(mt.lots || 0) + addQ) * 1e6) / 1e6;
                _clearPoolAddOutsideGuards();
                pending.status = 'sending';
                pending.statusText = 'Adding…';
                renderCustomConfirmBar(ui, pending, renderOpts);
                try {
                    const res = await window.TradingEngine?.modifyMergedTarget?.({
                        id: mt.id,
                        price: mt.price,
                        lots: nextTotal,
                        symbol: mt.symbol || pending.symbol,
                        accountId: pending.accountId
                    });
                    if (res && res.success === false) throw new Error(res.error || 'Add failed');
                    if (ui._pendingTargetConfirm === pending) {
                        ui._dismissTargetConfirmBar?.({ revert: false });
                    }
                    ui.syncNativeChartLines?.();
                    if (ui.isBottomPanelOpen) ui.renderBottomTradingPanel?.();
                    ui.logActivity?.(`Added to ${roleTag} Pool`, `+${fmtQ(addQ)} -> ${fmtQ(nextTotal)} @ ${Number(mt.price).toFixed(pending.decimals || 2)}`);
                    window.FyersAPI?.showToast?.(`Added +${fmtQ(addQ)} to POOL ${roleTag} (${fmtQ(nextTotal)} total)`, 'success');
                } catch (err) {
                    if (ui._pendingTargetConfirm === pending) {
                        pending.status = 'error';
                        pending.statusText = String((err && err.message) || err || 'Add failed');
                        renderCustomConfirmBar(ui, pending, renderOpts);
                    }
                }
            };

            if (decBtn) decBtn.onclick = () => {
                const cur = Number(qtyIn?.value || pending.addLots || 0);
                const next = Math.max(minStep, Math.round((cur - minStep) * 1e6) / 1e6);
                if (qtyIn) qtyIn.value = String(next);
                syncControls(next);
            };
            if (incBtn) incBtn.onclick = () => {
                const cur = Number(qtyIn?.value || pending.addLots || 0);
                const next = Math.min(freeLots, Math.round((cur + minStep) * 1e6) / 1e6);
                if (qtyIn) qtyIn.value = String(next);
                syncControls(next);
            };
            if (halfBtn) halfBtn.onclick = () => {
                if (qtyIn) qtyIn.value = String(halfStepVal);
                syncControls(halfStepVal);
            };
            if (allBtn) allBtn.onclick = () => {
                if (qtyIn) qtyIn.value = String(freeLots);
                syncControls(freeLots);
            };
            if (goBtn) goBtn.onclick = executeConfirm;
            if (cancelBtn) cancelBtn.onclick = dismissCancel;
            if (qtyIn) {
                qtyIn.oninput = () => syncControls(qtyIn.value);
                qtyIn.onwheel = (ev) => {
                    if (!ev) return;
                    ev.preventDefault();
                    const cur = Number(qtyIn.value || pending.addLots || 0);
                    const next = ev.deltaY < 0
                        ? Math.min(freeLots, Math.round((cur + minStep) * 1e6) / 1e6)
                        : Math.max(minStep, Math.round((cur - minStep) * 1e6) / 1e6);
                    qtyIn.value = String(next);
                    syncControls(next);
                };
                qtyIn.onkeydown = (ev) => {
                    if (!ev) return;
                    ev.stopPropagation();
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        executeConfirm();
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        dismissCancel();
                    }
                };
            }

            _clearPoolAddOutsideGuards();
            const onDocDown = (ev) => {
                const tgt = ev && ev.target;
                if (tgt && tgt.closest && tgt.closest('#tv-target-confirm-bar, #tv-target-confirm-actions')) return;
                if (ui._pendingTargetConfirm === pending && pending.status === 'idle') dismissCancel();
            };
            const onIfDown = (ev) => {
                const hit = findCardChipHit(ui, ev);
                if (hit && hit.field === 'pool_add' && String(hit.mtId || '') === String(mt.id)) return;
                if (ui._pendingTargetConfirm === pending && pending.status === 'idle') dismissCancel();
            };
            const ifDoc = (typeof ui._resolveIframeDoc === 'function') ? ui._resolveIframeDoc() : null;
            try { document.addEventListener('mousedown', onDocDown, true); } catch (_) {}
            try { document.addEventListener('touchstart', onDocDown, { passive: true, capture: true }); } catch (_) {}
            if (ifDoc && typeof ifDoc.addEventListener === 'function') {
                try { ifDoc.addEventListener('mousedown', onIfDown, true); } catch (_) {}
                try { ifDoc.addEventListener('touchstart', onIfDown, { passive: true, capture: true }); } catch (_) {}
            }
            window._tvPoolAddDismissBound = { onDocDown, onIfDown, ifDoc };

            placeInlineOrDock();
            if (qtyIn && !(renderOpts && renderOpts.skipFocus) && (window.innerWidth || 1200) > 680) {
                try { qtyIn.focus(); qtyIn.select(); } catch (_) {}
            }
            return true;
        }
        return false;
    }

    function bindIframeInteractions(ui, iframeDoc) {
        if (!ui || !iframeDoc || iframeDoc._tvHoverScaleBound) return;
        iframeDoc._tvHoverScaleBound = true;
        if (typeof ui._getLineCanvasHitMetrics === 'function' && !ui._tvHitMetricsToolWrapped) {
            const origGetHitMetrics = ui._getLineCanvasHitMetrics.bind(ui);
            ui._tvHitMetricsToolWrapped = true;
            ui._getLineCanvasHitMetrics = function () {
                const m = origGetHitMetrics.apply(this, arguments);
                if (!m || !m.cache) return m;
                const d = window.TVDraftOrderModes;
                if (d && ((typeof d.isCleanChartMode === 'function' && d.isCleanChartMode())
                    || (typeof d.isPointerBlockedByDrawingTool === 'function' && d.isPointerBlockedByDrawingTool()))) {
                    return { ...m, cache: null };
                }
                return m;
            };
        }
        let downEmptyPt = null;
        let downRevHit = null;
        let downChipHit = null;
        let downExecHit = null;
        iframeDoc.addEventListener('wheel', () => {
            ui._lastWheelAt = Date.now();
            notifyChartScroll(ui, false);
            if (!ui._pendingTargetConfirm && !ui._isDraggingTargetLine && !(ui._posDragSession && ui._posDragSession.activated) && !ui._isPointerInClusterPicker) {
                if (ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || ui._activeClusterSelection) {
                    dismissClusterAndHover(ui, iframeDoc);
                }
            }
        }, { passive: true, capture: true });
        iframeDoc.addEventListener('touchmove', () => {
            if (!shouldBlockTouchScroll(ui)) notifyChartScroll(ui, true);
        }, { passive: true });
        iframeDoc.addEventListener('mousedown', (e) => {
            if (window.TVDraftOrderModes && ((typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode())
                || (typeof window.TVDraftOrderModes.isPointerBlockedByDrawingTool === 'function' && window.TVDraftOrderModes.isPointerBlockedByDrawingTool(e)))) {
                downRevHit = null;
                downChipHit = null;
                downEmptyPt = null;
                return;
            }
            const onMain = e && e.button === 0 && typeof ui._isMainChartCanvasTarget === 'function' && ui._isMainChartCanvasTarget(e.target);
            downExecHit = null;
            if (onMain && e.target && typeof e.target.getBoundingClientRect === 'function') {
                const cvR = e.target.getBoundingClientRect();
                const exHit = findExecMarkerAtPoint(ui, e.clientX - cvR.left, e.clientY - cvR.top);
                if (exHit) downExecHit = { hit: exHit, x: e.clientX, y: e.clientY, rect: cvR };
            }
            downChipHit = onMain ? findCardChipHit(ui, e) : null;
            if (downChipHit) {
                downExecHit = null;
                downRevHit = null;
                downChipHit.x = e.clientX;
                downChipHit.y = e.clientY;
                downEmptyPt = null;
                ui._pendingLineClick = null;
                ui._pendingQtyClick = null;
                if (e.preventDefault) e.preventDefault();
                if (e.stopPropagation) e.stopPropagation();
                if (e.stopImmediatePropagation) e.stopImmediatePropagation();
                return;
            }
            downRevHit = onMain ? isReverseBtnHit(ui, e) : null;
            if (downRevHit) {
                downExecHit = null;
                downRevHit.x = e.clientX;
                downRevHit.y = e.clientY;
                downEmptyPt = null;
                ui._pendingLineClick = null;
                ui._pendingQtyClick = null;
                if (e.preventDefault) e.preventDefault();
                if (e.stopPropagation) e.stopPropagation();
                if (e.stopImmediatePropagation) e.stopImmediatePropagation();
                return;
            }
            const hasActive = Boolean(ui._pendingLineClick || ui._pendingQtyClick || ui._posDragSession || ui._isDraggingTargetLine || downExecHit);
            downEmptyPt = (onMain && !hasActive) ? { x: e.clientX, y: e.clientY } : null;
            if (onMain && !hasActive) maybeHandleDraftChartClickStart(ui, e);
            else ui._pendingDraftEmptyClick = null;
        }, true);
        iframeDoc.addEventListener('mousemove', () => {
            if (ui._mouseIsDownInChart && !ui._isDraggingTargetLine && !(ui._posDragSession && ui._posDragSession.activated)) {
                notifyChartScroll(ui, false);
            }
        }, true);
        iframeDoc.addEventListener('mouseup', (e) => {
            const exClick = downExecHit;
            downExecHit = null;
            if (exClick && e && e.button === 0 && Math.abs((e.clientX || 0) - exClick.x) < 8 && Math.abs((e.clientY || 0) - exClick.y) < 8) {
                downEmptyPt = null;
                const ex = exClick.hit;
                if (ex && ex.count >= 1) {
                    const cBundle = _buildCandleOrdersBundle(ui, ex);
                    if (cBundle && cBundle.members.length > 0) {
                        const iframeElNow = (ui.widget && ui.widget._iFrame) || (window.tvWidget && window.tvWidget._iFrame) || document.querySelector('iframe[id^="tradingview_"]');
                        const ifR = iframeElNow && iframeElNow.getBoundingClientRect ? iframeElNow.getBoundingClientRect() : { left: 0, top: 0 };
                        const ab = ex.anchorBounds;
                        const lL = ab ? ab.localLeft : (ex.x - 18);
                        const lR = ab ? ab.localRight : (ex.x + 18);
                        const lT = ab ? ab.localTop : (ex.y - 12);
                        const lB = ab ? ab.localBottom : (ex.y + 12);
                        const aRect = exClick.rect ? {
                            left: ifR.left + exClick.rect.left + lL,
                            right: ifR.left + exClick.rect.left + lR,
                            top: ifR.top + exClick.rect.top + lT,
                            bottom: ifR.top + exClick.rect.top + lB,
                            localLeft: lL,
                            localRight: lR,
                            localTop: lT,
                            localBottom: lB
                        } : null;
                        ui._hoverFromDock = false;
                        ui._hoverFromExecMarker = true;
                        renderDesktopClusterPicker(ui, cBundle, ex.adapter || cBundle.leaderAdapter || null, iframeDoc, null, aRect);
                    }
                } else if (ex && ex.leaderTicket != null && typeof ui._applyChartHoverState === 'function') {
                    ui._hoverFromDock = false;
                    ui._hoverFromExecMarker = true;
                    ui._applyChartHoverState(ex.leaderTicket, null, iframeDoc, ex.adapter || null);
                }
                return;
            }
            const chipClick = downChipHit;
            downChipHit = null;
            if (chipClick && e && e.button === 0 && Math.abs((e.clientX || 0) - chipClick.x) < 8 && Math.abs((e.clientY || 0) - chipClick.y) < 8) {
                downEmptyPt = null;
                ui._pendingLineClick = null;
                ui._pendingQtyClick = null;
                if (e.preventDefault) e.preventDefault();
                if (e.stopPropagation) e.stopPropagation();
                if (e.stopImmediatePropagation) e.stopImmediatePropagation();
                triggerCardChipAction(ui, chipClick);
                return;
            }
            const rHit = downRevHit;
            downRevHit = null;
            if (rHit && e && e.button === 0 && Math.abs((e.clientX || 0) - rHit.x) < 8 && Math.abs((e.clientY || 0) - rHit.y) < 8) {
                downEmptyPt = null;
                ui._pendingLineClick = null;
                ui._pendingQtyClick = null;
                if (e.preventDefault) e.preventDefault();
                if (e.stopPropagation) e.stopPropagation();
                if (e.stopImmediatePropagation) e.stopImmediatePropagation();
                openReverseFlow(ui, rHit.ticket);
                return;
            }
            const pt = downEmptyPt;
            downEmptyPt = null;
            if (maybeHandleDraftChartClickEnd(ui, e)) return;
            if (!pt || !e || e.button !== 0 || ui._pendingTargetConfirm || ui._isDraggingTargetLine) return;
            if (Math.abs((e.clientX || 0) - pt.x) < 6 && Math.abs((e.clientY || 0) - pt.y) < 6) {
                if (ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || ui._activeClusterSelection || ui._touchHoverPinned) {
                    dismissClusterAndHover(ui, iframeDoc, { force: true });
                }
            }
        }, true);
        iframeDoc.addEventListener('keydown', (e) => {
            if (!e || e.key !== 'Escape') return;
            if (ui._pendingTargetConfirm) return;
            const picker = document.getElementById('tv-cluster-picker');
            const hasPicker = Boolean(picker && picker.style.display !== 'none');
            const hasMobHud = Boolean(document.getElementById('tv-mobile-order-hud') && document.getElementById('tv-mobile-order-hud').style.display !== 'none');
            if (hasPicker || hasMobHud || ui._hoveredOrderTicket != null || ui._hoveredClusterKey != null || ui._activeClusterSelection || ui._touchHoverPinned) {
                dismissClusterAndHover(ui, iframeDoc, { force: true });
            }
        }, true);
        ensureExecChartSubscriptions(ui, iframeDoc);
    }

    function watchLinePaneViews(ui, line, data, epoch, applyFn) {
        try {
            const raw = line && line._line;
            if (!ui || !raw || typeof raw.paneViews !== 'function') return;
            const alive = () => Boolean(data && !data.destroyed && epoch === ui._lineEpoch && line && line._line && !line._line._isDestroyed && !raw._isDestroyed);
            const triggerPaint = () => {
                if (!alive()) return;
                try {
                    if (typeof applyFn === 'function') applyFn();
                    if (typeof ui._forceLineRedraw === 'function') ui._forceLineRedraw(line);
                    if (typeof ui._refreshOrderGroupHighlight === 'function') ui._refreshOrderGroupHighlight();
                    if (typeof ui._scheduleLayoutOverlappingLines === 'function') ui._scheduleLayoutOverlappingLines(20);
                    const m = raw._model || (typeof raw.model === 'function' && raw.model());
                    if (m) {
                        m.updateSource && m.updateSource(raw);
                        m.lightUpdate && m.lightUpdate();
                    }
                } catch (_) {}
            };
            const isPainted = () => {
                if (!alive()) return true;
                const m = typeof ui._getLineCanvasHitMetrics === 'function' ? ui._getLineCanvasHitMetrics(line) : null;
                return Boolean(m && m.cache && Number.isFinite(m.y) && Number.isFinite(m.cache.left) && Number.isFinite(m.cache.right) && (m.cache.right - m.cache.left > 4));
            };
            let paintRetries = 0;
            const verifyPaint = () => {
                try {
                    if (!alive() || isPainted()) return;
                    let px = 1;
                    try {
                        px = (typeof line.getPrice === 'function' && line._line && !line._line._isDestroyed) ? Number(line.getPrice()) : 0;
                    } catch (_) { px = 0; }
                    if (px > 0) triggerPaint();
                    if (++paintRetries < 8) {
                        setTimeout(() => requestAnimationFrame(verifyPaint), 55);
                    }
                } catch (_) {}
            };
            const pv = raw.paneViews();
            if (pv && pv.length > 0) {
                requestAnimationFrame(verifyPaint);
                return;
            }
            let tries = 0;
            const waitPv = () => {
                try {
                    if (!alive()) return;
                    const curPv = raw.paneViews();
                    if (curPv && curPv.length > 0) {
                        triggerPaint();
                        requestAnimationFrame(verifyPaint);
                        return;
                    }
                    if (++tries < 40) setTimeout(waitPv, 60);
                } catch (_) {}
            };
            setTimeout(waitPv, 40);
        } catch (_) {}
    }

    function ensureExecChartSubscriptions(ui, iframeDocOverride = null) {
        try {
            if (!ui || !window.tvWidget) return;
            const iframeDoc = iframeDocOverride || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
            const ch = window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null);
            if (!ch) return;
            try {
                const pwArr = _getChartPaneWidgets(ch);
                if (pwArr[0] && typeof pwArr[0]._drawSources === 'function' && !pwArr[0]._tvDrawOrderPatched) {
                    ensurePaneDrawOrderPatched(ui);
                }
            } catch (_) {}
            const ts = typeof ch.timeScale === 'function' ? ch.timeScale() : null;
            if (ts && typeof ts.subscribeVisibleLogicalRangeChange === 'function' && !ts._tvScrollFadeSub) {
                ts._tvScrollFadeSub = true;
                ts.subscribeVisibleLogicalRangeChange(() => {
                    scheduleExecCandleMarkersSync(ui, iframeDoc);
                    if (ui._hoverScaleState && (ui._hoverScaleState.animRaf != null || ui._hoverScaleState.restoring)) return;
                    if (!ui._mouseIsDownInChart && !(Date.now() - (ui._lastTouchInteractAt || 0) < 900) && !(Date.now() - (ui._lastWheelAt || 0) < 400)) return;
                    notifyChartScroll(ui, Date.now() - (ui._lastTouchInteractAt || 0) < 900);
                });
            }
            try {
                const cwE = ch._chartWidget;
                const mW = cwE && typeof cwE.model === 'function' ? cwE.model() : null;
                const mdlE = mW && typeof mW.model === 'function' ? mW.model() : mW;
                const msE = mdlE && typeof mdlE.mainSeries === 'function' ? mdlE.mainSeries() : null;
                const evE = msE && typeof msE.dataEvents === 'function' ? msE.dataEvents() : null;
                if (evE && !msE._tvExecDataSub) {
                    msE._tvExecDataSub = true;
                    try { evE.completed?.().subscribe?.(null, () => setTimeout(() => scheduleExecCandleMarkersSync(ui, iframeDoc), 40)); } catch (_) {}
                    try { evE.updated?.().subscribe?.(null, () => scheduleExecCandleMarkersSync(ui, iframeDoc)); } catch (_) {}
                }
            } catch (_) {}
            if (!ch._tvExecChartSub) {
                ch._tvExecChartSub = true;
                try { ch.onDataLoaded?.().subscribe?.(null, () => setTimeout(() => scheduleExecCandleMarkersSync(ui, iframeDoc), 60)); } catch (_) {}
                try { ch.onIntervalChanged?.().subscribe?.(null, () => setTimeout(() => scheduleExecCandleMarkersSync(ui, iframeDoc), 140)); } catch (_) {}
                try { ch.onSymbolChanged?.().subscribe?.(null, () => setTimeout(() => scheduleExecCandleMarkersSync(ui, iframeDoc), 180)); } catch (_) {}
            }
        } catch (_) {}
    }

    function _parseExecSecVal(raw) {
        if (raw == null || raw === '') return 0;
        if (typeof raw === 'number' || /^\s*\d+(\.\d+)?\s*$/.test(String(raw))) {
            const num = Number(raw);
            if (Number.isFinite(num) && num > 0) {
                return num > 1e11 ? Math.floor(num / 1000) : Math.floor(num);
            }
        }
        const parsed = Date.parse(String(raw));
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.floor(parsed / 1000);
        }
        return 0;
    }

    function _parsePosExecSec(pos) {
        if (!pos) return 0;
        const cands = [pos.open_ts, pos.open_time, pos.time, pos.time_msc, pos.time_setup_msc, pos.time_setup];
        for (let i = 0; i < cands.length; i++) {
            const sec = _parseExecSecVal(cands[i]);
            if (sec > 0) return sec;
        }
        return 0;
    }

    function _findBarSlotByExecSec(items, execSec) {
        if (!Array.isArray(items) || items.length === 0 || !(execSec > 0)) return -1;
        let lo = 0, hi = items.length - 1, best = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const it = items[mid];
            const rawT = it && it.value ? Number(it.value[0]) : NaN;
            const tSec = rawT > 1e11 ? Math.floor(rawT / 1000) : rawT;
            if (!Number.isFinite(tSec)) { lo = mid + 1; continue; }
            if (tSec <= execSec) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return best;
    }

    function _findBarIndexByExecSec(items, execSec) {
        const slot = _findBarSlotByExecSec(items, execSec);
        return slot >= 0 ? items[slot].index : -1;
    }

    function scheduleExecCandleMarkersSync(ui, iframeDocOverride = null) {
        if (!ui) return;
        try { ensurePaneDrawOrderPatched(ui); } catch (_) {}
        if (ui._tvExecMarkersRaf) return;
        ui._tvExecMarkersRaf = requestAnimationFrame(() => {
            ui._tvExecMarkersRaf = null;
            syncExecCandleMarkers(ui, iframeDocOverride);
        });
    }

    function _clearNativeExecShapes(ui) {
        if (!ui || !ui._tvNativeExecShapes) return;
        for (const entry of ui._tvNativeExecShapes.values()) {
            if (!entry) continue;
            entry.destroyed = true;
            try { if (entry.shape && typeof entry.shape.remove === 'function') entry.shape.remove(); } catch (_) {}
            entry.shape = null;
        }
        ui._tvNativeExecShapes.clear();
    }

    function _collectExecFillLegs(ui) {
        const legs = [];
        if (!ui) return legs;
        const seenTickets = new Set();
        const pushPosLegs = (pos, adapter = null) => {
            if (!pos) return;
            const ticket = pos.ticket;
            if (ticket != null) {
                const tk = String(ticket);
                if (seenTickets.has(tk)) return;
                seenTickets.add(tk);
            }
            const posSideU = String(pos.type || 'BUY').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
            const dec = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(pos.symbol) : 2;
            const fills = Array.isArray(pos.entryFills) && pos.entryFills.length > 0 ? pos.entryFills : null;
            let addedFromFills = 0;
            if (fills) {
                for (let i = 0; i < fills.length; i++) {
                    const f = fills[i];
                    if (!f) continue;
                    const fPx = Number(f.tradePrice ?? f.price ?? 0);
                    const fSec = _parseExecSecVal(f.ts ?? f.time ?? f.orderDateTime);
                    if (!(fPx > 0) || !(fSec > 0)) continue;
                    const fSideU = String(f.type || posSideU).toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                    const isBuy = fSideU === 'BUY';
                    legs.push({
                        ticket,
                        pos,
                        adapter,
                        execSec: fSec,
                        entryPx: fPx,
                        isBuy,
                        dir: isBuy ? 'buy' : 'sell',
                        lots: Number(f.lots ?? f.qty ?? pos.lots ?? 0),
                        dec
                    });
                    addedFromFills++;
                }
            }
            if (addedFromFills === 0) {
                const entryPx = Number(pos.open_price || 0);
                const execSec = _parsePosExecSec(pos);
                if (!(entryPx > 0) || !(execSec > 0)) return;
                const isBuy = posSideU === 'BUY';
                legs.push({
                    ticket,
                    pos,
                    adapter,
                    execSec,
                    entryPx,
                    isBuy,
                    dir: isBuy ? 'buy' : 'sell',
                    lots: Number(pos.lots || 0),
                    dec
                });
            }
        };

        if (ui.nativeLines && ui.nativeLines.size > 0) {
            for (const [ticket, data] of ui.nativeLines.entries()) {
                if (!data || data.destroyed || !data.pos) continue;
                pushPosLegs(data.pos, data.posLine || null);
            }
            return legs;
        }

        // Fallback during early page reload or replay reset before async createPositionLine builds nativeLines
        try {
            const curSym = String(ui.currentSymbol || '').split(':').pop().toUpperCase().trim();
            if (!curSym) return legs;
            const activeBrokerKey = window.TradingEngine ? window.TradingEngine.getActiveBrokerKey(ui.currentSymbol) : 'paper';
            let rawList = [];
            if (activeBrokerKey === 'paper' && window.PaperTrading) {
                rawList = typeof window.PaperTrading.getPositionsForChart === 'function'
                    ? window.PaperTrading.getPositionsForChart(ui.currentSymbol)
                    : (typeof window.PaperTrading.getPositions === 'function' ? window.PaperTrading.getPositions() : []);
            } else {
                rawList = Array.isArray(ui.positions) && ui.positions.length > 0
                    ? ui.positions
                    : ((activeBrokerKey === 'mt5' && window.MT5API && Array.isArray(window.MT5API.positions)) ? window.MT5API.positions : []);
            }
            const activeAccObj = (activeBrokerKey === 'mt5' && window.MT5API && typeof window.MT5API.getActiveAccount === 'function')
                ? window.MT5API.getActiveAccount()
                : null;
            const activeAccId = activeAccObj ? String(activeAccObj.id) : (window.MT5API && window.MT5API.activeAccountId ? String(window.MT5API.activeAccountId) : '');
            for (let i = 0; i < (rawList || []).length; i++) {
                const p = rawList[i];
                if (!p) continue;
                if (activeBrokerKey === 'mt5' && activeAccId && p.account_id && String(p.account_id) !== activeAccId) continue;
                const pSym = String(p.symbol || '').split(':').pop().toUpperCase().trim();
                if (pSym !== curSym) continue;
                pushPosLegs(p, null);
            }
        } catch (_) {}
        return legs;
    }

    function _resolveChartSeriesAxes(ui, paneState = null) {
        try {
            const stModel = paneState && typeof paneState.model === 'function' ? paneState.model() : null;
            let model = stModel && typeof stModel.mainSeries === 'function' ? stModel : null;
            let ch = null;
            if (!model && window.tvWidget) {
                ch = window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null);
                const cw = ch && ch._chartWidget;
                const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (ch && typeof ch.model === 'function' ? ch.model() : null);
                model = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
            }
            const ms = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
            const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
            const items = bars
                ? (typeof bars.items === 'function'
                    ? bars.items()
                    : (Array.isArray(bars._items)
                        ? bars._items.slice(Number.isFinite(bars._start) ? bars._start : 0, Number.isFinite(bars._end) ? bars._end : bars._items.length)
                        : null))
                : null;
            const ts = model && typeof model.timeScale === 'function' ? model.timeScale() : null;
            const ps = ms && typeof ms.priceScale === 'function' ? ms.priceScale() : null;
            const firstVal = ms && typeof ms.firstValue === 'function' ? ms.firstValue() : NaN;
            return { ch, model, ms, items, ts, ps, firstVal };
        } catch (_) {
            return { ch: null, model: null, ms: null, items: null, ts: null, ps: null, firstVal: NaN };
        }
    }

    function _computeExecCandleRenderData(ui, axes, paneW = 1200, paneH = 600) {
        const res = {
            ready: false,
            needsRetry: false,
            legCount: 0,
            candleGroups: [],
            sideArrows: [],
            markers: [],
            sig: ''
        };
        if (!ui) return res;
        const cleanHide = Boolean(window.TVDraftOrderModes && typeof window.TVDraftOrderModes.isCleanChartMode === 'function' && window.TVDraftOrderModes.isCleanChartMode());
        if (cleanHide) {
            res.ready = true;
            return res;
        }
        const legs = _collectExecFillLegs(ui);
        res.legCount = legs.length;
        if (!legs.length) {
            res.ready = true;
            return res;
        }
        const { items, ts, ps, firstVal } = axes || {};
        if (!items || !items.length || !ts || typeof ts.indexToCoordinate !== 'function' || !ps || typeof ps.priceToCoordinate !== 'function' || !Number.isFinite(firstVal)) {
            res.needsRetry = true;
            return res;
        }
        res.ready = true;
        const barSpacing = (typeof ts.barSpacing === 'function' ? ts.barSpacing() : Number(ts._barSpacing)) || 8;
        const activeGroups = new Map();
        const sideArrowMap = new Map();
        const firstBarRaw = items[0] && items[0].value ? Number(items[0].value[0]) : NaN;
        const firstBarSec = Number.isFinite(firstBarRaw) ? (firstBarRaw > 1e11 ? Math.floor(firstBarRaw / 1000) : Math.floor(firstBarRaw)) : 0;

        for (let i = 0; i < legs.length; i++) {
            const leg = legs[i];
            const slotIdx = _findBarSlotByExecSec(items, leg.execSec);
            if (slotIdx < 0) {
                if (firstBarSec > 0 && leg.execSec < firstBarSec) {
                    res.needsRetry = true;
                }
                continue;
            }
            const barItem = items[slotIdx];
            const barIdx = barItem ? barItem.index : -1;
            if (!Number.isFinite(barIdx) || barIdx < 0) {
                res.needsRetry = true;
                continue;
            }
            const rawBarT = barItem && barItem.value ? Number(barItem.value[0]) : leg.execSec;
            const barTimeSec = rawBarT > 1e11 ? Math.floor(rawBarT / 1000) : Math.floor(rawBarT);
            const barHigh = barItem && barItem.value && Number.isFinite(Number(barItem.value[2])) ? Number(barItem.value[2]) : leg.entryPx;
            const barLow = barItem && barItem.value && Number.isFinite(Number(barItem.value[3])) ? Number(barItem.value[3]) : leg.entryPx;

            const x = ts.indexToCoordinate(barIdx);
            if (!Number.isFinite(x)) {
                res.needsRetry = true;
                continue;
            }
            const anchorPx = leg.isBuy ? barLow : barHigh;
            const yAnchorRaw = ps.priceToCoordinate(anchorPx, firstVal);
            const yExecRaw = ps.priceToCoordinate(leg.entryPx, firstVal);

            const grpKey = `${barTimeSec}:${leg.dir}`;
            let grp = activeGroups.get(grpKey);
            if (!grp) {
                const yHit = Number.isFinite(yAnchorRaw) ? (yAnchorRaw + (leg.isBuy ? 13 : -13)) : NaN;
                grp = {
                    key: grpKey,
                    dir: leg.dir,
                    isBuy: leg.isBuy,
                    color: leg.isBuy ? '#2962ff' : '#f23645',
                    barIdx,
                    barTimeSec,
                    entryPx: leg.entryPx,
                    x,
                    yAnchorRaw,
                    y: Number.isFinite(yHit) ? Math.round(yHit) : -999,
                    tickets: [],
                    ticketSet: new Set(),
                    adapters: [],
                    tipLines: []
                };
                activeGroups.set(grpKey, grp);
            }
            if (leg.ticket != null) {
                const tk = String(leg.ticket);
                if (!grp.ticketSet.has(tk)) {
                    grp.ticketSet.add(tk);
                    grp.tickets.push(leg.ticket);
                    if (leg.adapter) grp.adapters.push(leg.adapter);
                }
            }
            grp.tipLines.push(`${leg.dir.toUpperCase()} ${leg.lots} @ ${leg.entryPx.toFixed(leg.dec)} (#${leg.ticket})`);

            // Exact-price side arrow (◀) per distinct (candle, side, exactPrice) matching SuperTrend Strategy
            const pxKey = `${barTimeSec}:${leg.dir}:${leg.entryPx.toFixed(leg.dec)}`;
            let sa = sideArrowMap.get(pxKey);
            if (!sa) {
                const tipOffset = Math.max(1.5, Math.min(5, barSpacing * 0.28));
                sa = {
                    key: pxKey,
                    dir: leg.dir,
                    isBuy: leg.isBuy,
                    color: leg.isBuy ? '#2962ff' : '#f23645',
                    barIdx,
                    barTimeSec,
                    entryPx: leg.entryPx,
                    xTip: x + tipOffset,
                    yExecRaw,
                    tickets: [],
                    ticketSet: new Set(),
                    adapters: []
                };
                sideArrowMap.set(pxKey, sa);
            }
            if (leg.ticket != null) {
                const tk = String(leg.ticket);
                if (!sa.ticketSet.has(tk)) {
                    sa.ticketSet.add(tk);
                    sa.tickets.push(leg.ticket);
                    if (leg.adapter) sa.adapters.push(leg.adapter);
                }
            }
        }

        const sigParts = [];
        for (const grp of activeGroups.values()) {
            const count = grp.tipLines.length || grp.tickets.length;
            grp.count = count;
            res.candleGroups.push(grp);
            sigParts.push(`${grp.key}:${count}:${grp.tickets.join(',')}`);
            if (Number.isFinite(grp.x) && Number.isFinite(grp.y)) {
                const dirSignHit = grp.isBuy ? 1 : -1;
                const yHitCenter = Number.isFinite(grp.yAnchorRaw)
                    ? Math.round(grp.yAnchorRaw + dirSignHit * (count >= 2 ? 18 : 13))
                    : grp.y;
                const yHitHalf = count >= 2 ? 17 : 13;
                const ab = {
                    localLeft: Math.round(grp.x - 16),
                    localRight: Math.round(grp.x + 16),
                    localTop: Math.round(yHitCenter - yHitHalf),
                    localBottom: Math.round(yHitCenter + yHitHalf)
                };
                grp.anchorBounds = ab;
                if (grp.x >= -16 && grp.x <= paneW + 16 && yHitCenter >= -22 && yHitCenter <= paneH + 22) {
                    res.markers.push({
                        key: grp.key,
                        clusterKey: grp.key,
                        anchorBounds: ab,
                        barIdx: grp.barIdx,
                        barTimeSec: grp.barTimeSec,
                        ticket: grp.tickets[0],
                        leaderTicket: grp.tickets[0],
                        tickets: grp.tickets,
                        adapter: grp.adapters[0] || null,
                        x: Math.round(grp.x),
                        y: yHitCenter,
                        ry: yHitHalf,
                        count,
                        buyCount: grp.isBuy ? count : 0,
                        sellCount: grp.isBuy ? 0 : count,
                        isBuy: grp.isBuy,
                        isMixed: false,
                        color: grp.color
                    });
                }
            }
        }

        // Side arrows keep their OWN ticket(s) when separated (>= 10px gap), and ONLY merge orders that vertically overlap (< 10px)
        const sideByBarDir = new Map();
        for (const sa of sideArrowMap.values()) {
            res.sideArrows.push(sa);
            sigParts.push(`S:${sa.key}:${sa.tickets.join(',')}`);
            if (!Number.isFinite(sa.xTip) || !Number.isFinite(sa.yExecRaw)) continue;
            const grpKey = `${sa.barTimeSec}:${sa.dir}`;
            let arr = sideByBarDir.get(grpKey);
            if (!arr) { arr = []; sideByBarDir.set(grpKey, arr); }
            arr.push(sa);
        }
        const SIDE_OVERLAP_PX = 10;
        for (const [grpKey, list] of sideByBarDir.entries()) {
            list.sort((a, b) => a.yExecRaw - b.yExecRaw);
            const yClusters = [];
            for (let i = 0; i < list.length; i++) {
                const sa = list[i];
                const lastC = yClusters.length ? yClusters[yClusters.length - 1] : null;
                if (lastC && Math.abs(sa.yExecRaw - lastC.prevY) < SIDE_OVERLAP_PX) {
                    lastC.items.push(sa);
                    lastC.prevY = sa.yExecRaw;
                } else {
                    yClusters.push({ items: [sa], prevY: sa.yExecRaw });
                }
            }
            for (let cIdx = 0; cIdx < yClusters.length; cIdx++) {
                const itemsInC = yClusters[cIdx].items;
                const cTickets = [];
                const cTicketSet = new Set();
                const cAdapters = [];
                let minY = Infinity, maxY = -Infinity, sumY = 0, maxTipX = -Infinity, minTipX = Infinity;
                for (let k = 0; k < itemsInC.length; k++) {
                    const sa = itemsInC[k];
                    minY = Math.min(minY, sa.yExecRaw);
                    maxY = Math.max(maxY, sa.yExecRaw);
                    sumY += sa.yExecRaw;
                    minTipX = Math.min(minTipX, sa.xTip);
                    maxTipX = Math.max(maxTipX, sa.xTip);
                    for (let tI = 0; tI < sa.tickets.length; tI++) {
                        const tk = sa.tickets[tI];
                        const tkS = String(tk);
                        if (!cTicketSet.has(tkS)) {
                            cTicketSet.add(tkS);
                            cTickets.push(tk);
                        }
                    }
                    for (let aI = 0; aI < sa.adapters.length; aI++) {
                        if (sa.adapters[aI]) cAdapters.push(sa.adapters[aI]);
                    }
                }
                const firstSa = itemsInC[0];
                const avgY = sumY / itemsInC.length;
                const ab = {
                    localLeft: Math.round(minTipX - 4),
                    localRight: Math.round(maxTipX + 10),
                    localTop: Math.round(minY - 7),
                    localBottom: Math.round(maxY + 7)
                };
                const sKey = itemsInC.length === 1 && cTickets.length <= 1
                    ? `side:${firstSa.key}`
                    : `sidegrp:${grpKey}:${cIdx}:${Math.round(avgY)}`;
                if (maxTipX >= -16 && minTipX <= paneW + 16 && maxY >= -16 && minY <= paneH + 16) {
                    res.markers.push({
                        key: sKey,
                        clusterKey: sKey,
                        anchorBounds: ab,
                        isSideArrow: true,
                        barIdx: firstSa.barIdx,
                        barTimeSec: firstSa.barTimeSec,
                        ticket: cTickets[0],
                        leaderTicket: cTickets[0],
                        tickets: cTickets,
                        adapter: cAdapters[0] || null,
                        x: Math.round((minTipX + maxTipX) / 2 + 3),
                        y: Math.round(avgY),
                        ry: Math.max(5, Math.round((maxY - minY) / 2 + 5)),
                        count: cTickets.length,
                        buyCount: firstSa.isBuy ? cTickets.length : 0,
                        sellCount: firstSa.isBuy ? 0 : cTickets.length,
                        isBuy: firstSa.isBuy,
                        isMixed: false,
                        color: firstSa.color
                    });
                }
            }
        }
        res.sig = `${items.length}|${sigParts.join(';')}`;
        return res;
    }

    function _drawExecCandleMarkersInPane(pw, ctx, meta, ui) {
        try {
            if (!pw || !ctx || !ui) return;
            const st = typeof pw.state === 'function' ? pw.state() : null;
            const axes = _resolveChartSeriesAxes(ui, st);
            const canvasEl = ctx.canvas;
            const paneW = (canvasEl && canvasEl.clientWidth > 0) ? canvasEl.clientWidth : ((meta && Number(meta.mediaSize?.width) > 0) ? meta.mediaSize.width : 1200);
            const paneH = (canvasEl && canvasEl.clientHeight > 0) ? canvasEl.clientHeight : ((meta && Number(meta.mediaSize?.height) > 0) ? meta.mediaSize.height : 600);
            const data = _computeExecCandleRenderData(ui, axes, paneW, paneH);
            ui._tvExecCandleMarkers = data.markers;
            ui._tvLastPaintedExecSig = data.sig;
            if (!data.candleGroups.length && !data.sideArrows.length) return;

            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const outlineCol = isDark ? 'rgba(19, 23, 34, 0.94)' : 'rgba(255, 255, 255, 0.96)';
            const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
            const curScaleX = (m && Number.isFinite(m.a) && m.a > 0) ? m.a : 1;
            const ratio = (meta && Number(meta.pixelRatio) > 0)
                ? Number(meta.pixelRatio)
                : ((meta && Number(meta.horizontalPixelRatio) > 0)
                    ? Number(meta.horizontalPixelRatio)
                    : ((canvasEl && canvasEl.clientWidth > 0) ? (canvasEl.width / canvasEl.clientWidth) : (typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1)));
            const adjScale = curScaleX > 0 ? (ratio / curScaleX) : 1;

            ctx.save();
            if (Math.abs(adjScale - 1) > 0.02) {
                ctx.scale(adjScale, adjScale);
            }
            if (paneW > 0 && paneH > 0) {
                ctx.beginPath();
                ctx.rect(0, 0, paneW, paneH);
                ctx.clip();
            }

            // 1. Vertical candle arrow below low (BUY ▲) / above high (SELL ▼) matching TradingView thin long arrow
            for (let i = 0; i < data.candleGroups.length; i++) {
                const grp = data.candleGroups[i];
                if (!Number.isFinite(grp.x) || !Number.isFinite(grp.yAnchorRaw)) continue;
                if (grp.x < -20 || grp.x > paneW + 20) continue;
                const cx = Math.round(grp.x);
                const dirSign = grp.isBuy ? 1 : -1;
                const tipY = Math.round(grp.yAnchorRaw) + dirSign * 6;
                if (tipY < -20 || tipY > paneH + 20) continue;

                ctx.beginPath();
                ctx.moveTo(cx, tipY);
                ctx.lineTo(cx + 4.5, tipY + dirSign * 5);
                ctx.lineTo(cx + 1.5, tipY + dirSign * 5);
                ctx.lineTo(cx + 1.5, tipY + dirSign * 14);
                ctx.lineTo(cx - 1.5, tipY + dirSign * 14);
                ctx.lineTo(cx - 1.5, tipY + dirSign * 5);
                ctx.lineTo(cx - 4.5, tipY + dirSign * 5);
                ctx.closePath();
                ctx.fillStyle = grp.color;
                ctx.fill();

                if (grp.count >= 2) {
                    const txt = `×${grp.count}`;
                    const ty = tipY + dirSign * 21;
                    ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.lineWidth = 2.6;
                    ctx.strokeStyle = outlineCol;
                    ctx.strokeText(txt, cx, ty);
                    ctx.fillStyle = grp.color;
                    ctx.fillText(txt, cx, ty);
                }
            }

            // 2. Exact execution-price side arrow (◀) matching TradingView Strategy arrow_left size & silhouette
            for (let i = 0; i < data.sideArrows.length; i++) {
                const sa = data.sideArrows[i];
                if (!Number.isFinite(sa.xTip) || !Number.isFinite(sa.yExecRaw)) continue;
                const tx = Math.round(sa.xTip);
                const ty = Math.round(sa.yExecRaw);
                if (tx < -20 || tx > paneW + 20 || ty < -14 || ty > paneH + 14) continue;

                ctx.beginPath();
                ctx.moveTo(tx, ty);
                ctx.lineTo(tx + 6.5, ty - 4.0);
                ctx.lineTo(tx + 6.5, ty + 4.0);
                ctx.closePath();
                ctx.fillStyle = sa.color;
                ctx.fill();
                ctx.lineJoin = 'round';
                ctx.lineWidth = 1.0;
                ctx.strokeStyle = outlineCol;
                ctx.stroke();
            }

            ctx.restore();
        } catch (_) {}
    }

    function syncExecCandleMarkers(ui, iframeDocOverride = null) {
        try {
            if (!ui) return;
            const iframeDoc = iframeDocOverride || (typeof ui._resolveIframeDoc === 'function' ? ui._resolveIframeDoc() : null);
            const legacyLayer = iframeDoc ? iframeDoc.getElementById('tv-exec-candle-layer') : null;
            if (legacyLayer) legacyLayer.remove();
            if (ui._tvNativeExecShapes && ui._tvNativeExecShapes.size > 0) {
                _clearNativeExecShapes(ui);
            }

            ensurePaneDrawOrderPatched(ui);
            if (iframeDoc && !iframeDoc._tvHoverScaleBound) {
                bindIframeInteractions(ui, iframeDoc);
            } else {
                ensureExecChartSubscriptions(ui, iframeDoc);
            }

            const axes = _resolveChartSeriesAxes(ui, null);
            const canvas = iframeDoc && typeof ui._getMainChartPaneCanvas === 'function' ? ui._getMainChartPaneCanvas(iframeDoc) : null;
            const paneHost = canvas && canvas.parentElement;
            const paneW = (canvas && canvas.clientWidth) || (paneHost && paneHost.clientWidth) || 1200;
            const paneH = (canvas && canvas.clientHeight) || (paneHost && paneHost.clientHeight) || 600;
            const data = _computeExecCandleRenderData(ui, axes, paneW, paneH);
            ui._tvExecCandleMarkers = data.markers;

            if (data.needsRetry && !ui._tvExecRetryTimer) {
                const sigNow = `${data.legCount}:${axes && axes.items ? axes.items.length : 0}`;
                if (ui._tvExecLastRetrySig !== sigNow) {
                    ui._tvExecLastRetrySig = sigNow;
                    ui._tvExecRetryCount = 0;
                }
                if ((ui._tvExecRetryCount || 0) < 20) {
                    ui._tvExecRetryCount = (ui._tvExecRetryCount || 0) + 1;
                    ui._tvExecRetryTimer = setTimeout(() => {
                        ui._tvExecRetryTimer = null;
                        scheduleExecCandleMarkersSync(ui, iframeDoc);
                    }, 220);
                }
            } else if (!data.needsRetry) {
                ui._tvExecRetryCount = 0;
            }

            if (axes && axes.model && typeof axes.model.lightUpdate === 'function' && ui._tvLastPaintedExecSig !== data.sig) {
                axes.model.lightUpdate();
            }
        } catch (_) {}
    }

    function findExecMarkerAtPoint(ui, localX, localY) {
        const list = ui && ui._tvExecCandleMarkers;
        if (!Array.isArray(list) || !list.length) return null;
        let best = null, bestScore = Infinity;
        for (let i = 0; i < list.length; i++) {
            const m = list[i];
            const rx = m.isSideArrow ? 7 : (m.count >= 2 ? 20 : 14);
            const ry = m.isSideArrow ? (Number(m.ry) || 5) : (Number(m.ry) || 13);
            const dx = Math.abs(localX - m.x);
            const dy = Math.abs(localY - m.y);
            if (dx <= rx && dy <= ry) {
                const d = Math.hypot(dx, dy);
                // Side arrows sit tightly at exact price and are smaller targets; prioritize direct side hits when overlapping
                const score = m.isSideArrow ? (d - 6) : d;
                if (score < bestScore) {
                    bestScore = score;
                    best = m;
                }
            }
        }
        return best;
    }

    function resolveHoverPreviewValues(ui, spec = {}) {
        if (!ui) return null;
        const side = String(spec.side || ui.selectedSide || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        const isBuy = side === 'BUY';
        const mode = String(spec.orderType || 'market').toLowerCase();
        const isMarket = mode === 'market';
        const isExactLimit = mode === 'exact_limit';
        const quoteSource = spec.quoteSource === 'ask' ? 'ask' : (spec.quoteSource === 'bid' ? 'bid' : (isBuy ? 'ask' : 'bid'));
        let rawPx = 0;
        if (isExactLimit) {
            const frozen = Number(spec.frozenPrice || 0);
            rawPx = frozen > 0 ? frozen : (quoteSource === 'ask' ? Number(ui.currentAsk) : Number(ui.currentBid));
        } else if (isMarket) {
            rawPx = isBuy ? Number(ui.currentAsk) : Number(ui.currentBid);
        } else {
            rawPx = Number(spec.price || ui.limitPrice) || (isBuy ? Number(ui.currentAsk) : Number(ui.currentBid));
        }
        if (!(rawPx > 0)) return null;
        const lots = Number(ui.lots) || ui._getSymbolVolumeSpec(ui.currentSymbol).min_lot || 0.01;
        const formattedPx = ui.formatPrice(rawPx);
        const tag = isExactLimit
            ? (Number(spec.frozenPrice || 0) > 0 ? `LOCKED @ ${quoteSource.toUpperCase()}` : `EXACT LMT @ ${quoteSource.toUpperCase()}`)
            : (isMarket ? (ui.settings?.oneClickTrading ? 'MKT · 1-Click' : 'MKT Preview') : `${mode.toUpperCase()} Preview`);
        return { side, isBuy, mode, price: rawPx, lots, text: `${side} ${tag} @ ${formattedPx}` };
    }

    function updateOrderHoverPreview(ui) {
        const st = ui && ui._hoverPreview;
        if (!st || !st.line || st.creating) return;
        const vals = resolveHoverPreviewValues(ui, st.spec || {});
        if (!vals) return;
        try {
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);
            const dirStyleKey = `${vals.side}:${isDark ? 'D' : 'L'}`;
            if (st.lastDir !== dirStyleKey) {
                st.lastDir = dirStyleKey;
                const accentHex = vals.isBuy ? '#2962ff' : '#f23645';
                st.line._tvIsEntryLine = true;
                st.line.setDirection(vals.isBuy ? 'buy' : 'sell');
                if (typeof ui._styleOrderTargetLine === 'function') ui._styleOrderTargetLine(st.line, accentHex, 0.94);
                const prevBg = isDark
                    ? (vals.isBuy ? 'rgba(30, 58, 138, 0.42)' : 'rgba(127, 29, 29, 0.42)')
                    : (vals.isBuy ? 'rgba(239, 246, 255, 0.96)' : 'rgba(254, 242, 242, 0.96)');
                if (typeof st.line.setBodyBackgroundColor === 'function') st.line.setBodyBackgroundColor(prevBg);
                ui._patchLineOrderIdCanvasRenderer?.(st.line, '__HOVER_PREVIEW__', 1, 'main');
                ui._forceLineRedraw?.(st.line);
            }
            if (st.lastPrice !== vals.price) {
                st.lastPrice = vals.price;
                st.line.setPrice(vals.price);
            }
            if (st.lastLots !== vals.lots) {
                st.lastLots = vals.lots;
                st.line.setQuantity(String(vals.lots));
            }
            if (st.lastText !== vals.text) {
                st.lastText = vals.text;
                st.line.setText(vals.text);
            }
        } catch (_) {}
    }

    function hideOrderHoverPreview(ui) {
        if (!ui) return;
        ui._hoverPreviewEpoch = Number(ui._hoverPreviewEpoch || 0) + 1;
        if (ui._hoverPreviewGuardTmr) {
            clearInterval(ui._hoverPreviewGuardTmr);
            ui._hoverPreviewGuardTmr = null;
        }
        if (ui._hoverPreview && ui._hoverPreview.line) {
            try { ui._hoverPreview.line.remove(); } catch (_) {}
        }
        ui._hoverPreview = null;
    }

    function showOrderHoverPreview(ui, spec = {}) {
        try {
            if (!ui || !window.tvWidget) return;
            const chart = window.tvWidget.activeChart ? window.tvWidget.activeChart() : window.tvWidget.chart();
            if (!chart || typeof chart.createOrderLine !== 'function' || !ui.isChartReadyForTradingPrimitives(chart)) return;

            try { ui.syncPricesWithChart(); } catch (_) {}
            const vals = resolveHoverPreviewValues(ui, spec);
            if (!vals) return;

            if (ui._hoverPreview) {
                ui._hoverPreview.spec = { ...spec, side: vals.side, orderType: vals.mode };
                if (ui._hoverPreview.line && !ui._hoverPreview.creating) {
                    updateOrderHoverPreview(ui);
                }
                return;
            }

            const epoch = ++ui._hoverPreviewEpoch;
            const state = {
                spec: { ...spec, side: vals.side, orderType: vals.mode },
                epoch,
                creating: true,
                line: null,
                lastPrice: null,
                lastText: null,
                lastLots: null,
                lastDir: null
            };
            ui._hoverPreview = state;
            if (!ui._hoverPreviewGuardTmr) {
                ui._hoverPreviewGuardTmr = setInterval(() => {
                    if (!ui._hoverPreview) { clearInterval(ui._hoverPreviewGuardTmr); ui._hoverPreviewGuardTmr = null; return; }
                    try {
                        const doc = (document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe'))?.contentDocument || document;
                        const hoverSel = '#tv-native-onchart-trade-widget .tv-dom-action-btn:hover, #tv-custom-trade-widget .tv-dom-action-btn:hover, #tv-custom-trade-widget .tv-dom-btn:hover, #btn-execute:hover, .tv-split-buy:hover, .tv-split-sell:hover';
                        const isHoveringBtn = Boolean(document.querySelector(hoverSel) || (doc && doc !== document && doc.querySelector(hoverSel)));
                        if (!isHoveringBtn) hideOrderHoverPreview(ui);
                    } catch (_) {}
                }, 250);
            }

            chart.createOrderLine().then(line => {
                if (!line) return;
                if (epoch !== ui._hoverPreviewEpoch || ui._hoverPreview !== state) {
                    try { line.remove(); } catch (_) {}
                    return;
                }
                state.creating = false;
                state.line = line;
                line._tvIsEntryLine = true;
                line._tvHideAxisLabel = false;
                ui._markLineNonPersistent(line);
                line
                    .setLineStyle(2)
                    .setLineWidth(1)
                    .setExtendLeft(true)
                    .setCancellable(false)
                    .setEditable(false);
                try { if (typeof line.setLineLength === 'function') line.setLineLength(16, 'pixel'); } catch (_) {}
                try { ui._patchLineOrderIdCanvasRenderer(line, '__HOVER_PREVIEW__', 1, 'main'); } catch (_) {}
                updateOrderHoverPreview(ui);
            }).catch(() => {
                if (ui._hoverPreview === state) ui._hoverPreview = null;
            });
        } catch (_) {}
    }

    window.TVHoverPriceScale = {
        watchLinePaneViews,
        sync,
        cancel,
        markUserOverride,
        onDrawFrame,
        dismissClusterAndHover,
        notifyChartScroll,
        patchPriceAxisViews,
        bindIframeInteractions,
        isReverseBtnHit,
        findCardChipHit,
        findExecMarkerAtPoint,
        triggerCardChipAction,
        openInlinePoolAddConfirm,
        detectBadgeHit,
        _buildCardHoverChips,
        _drawCardHoverChips,
        openReverseFlow,
        executeReverseOrder,
        renderCustomConfirmBar,
        isPendingCrossingMarket,
        batchMovePendingOrders,
        queuePendingBatchMoveConfirm,
        executePendingBatchMerge,
        queuePendingMarketCrossConfirm,
        executePendingMarketCrossConfirm,
        initClusterDragSession,
        formatClusterDragPreview,
        finishClusterDragSession,
        executeClusterConfirm,
        getOrderCorridorBounds,
        isInOrderCorridor,
        hasActiveInteractionLock,
        setCardSqueezeTier,
        layoutOverlappingChartLines,
        renderOrderGroupBrackets,
        computeExpandedPriceRange,
        syncDragPriceRange,
        stopDragPriceRange,
        patchRoundedCardRenderer,
        ensurePaneDrawOrderPatched,
        isCardHoveredForClose,
        isAutoCancelCloseConfirm,
        scheduleCloseAutoCancel,
        clearCloseAutoCancel,
        collectOrderScalePrices,
        handleChartTouchTap,
        ensureConfirmCardCss,
        _computeQuickAxisActionsAtPrice,
        _isYBandClearOfOrders,
        maybeHandleDraftChartClickStart,
        maybeHandleDraftChartClickEnd,
        executeQuickAxisAction,
        hideCrosshairQuickRail,
        syncCrosshairQuickRail,
        showMobileEmptyTapHud,
        syncClusterSideRail,
        restoreLastClusterPicker,
        shouldKeepHoverAlive,
        isPointInHybridHoverZone,
        hideClusterSideRail,
        renderDesktopClusterPicker,
        hideDesktopClusterPicker,
        computeClusterPickerPosition: _computeClusterPickerPosition,
        prepareClusterForConfirm,
        restoreClusterPickerAfterEdit,
        shouldKeepHoverAlive,
        getLivePosPnl: _getLivePosPnl,
        refreshLiveTickValues,
        sumClusterTargetPnl,
        formatClusterLabel,
        fmtCompactTgt,
        formatClusterQty,
        renderLineHoverProjection,
        collapseExpandedCluster,
        queueClusterActionConfirm,
        executeClusterConfirm,
        syncMobileOrderHud,
        hideMobileOrderHud,
        positionCompactConfirmBar,
        applyConfirmCardExpandSlot,
        positionDesktopConfirmSlot,
        positionHoverProjectionInCard,
        findQtyTargetAtPoint,
        toggleQtyProjectionOnClick,
        shouldBlockTouchScroll,
        handleTouchDragStart,
        handleTouchDragMove,
        handleTouchDragEnd,
        onChartHoverForGroup,
        refreshOrderGroupHighlight,
        buildUniversalAllOrdersBundle: _buildUniversalAllOrdersBundle,
        syncUniversalOrdersPill,
        redrawVisibleOrderLines: () => _redrawVisibleOrderLines(window.TradeUIInstance),
        resolveTargetGlowMode: _resolveTargetGlowMode,
        resolveHoverPreviewValues,
        showOrderHoverPreview,
        updateOrderHoverPreview,
        hideOrderHoverPreview,
        updateLivePendingConfirmBar,
        enhanceHoverProjection,
        triggerSeedPendingTarget,
        triggerSeedClusterTarget,
        formatActiveClusterTargetText,
        resolvePosLineDragHit,
        resolveClusterBundleForEdit,
        installOrderActionTracer,
    };
    function ensurePaneDrawOrderPatched(ui) {
        try {
            const chart = window.tvWidget && (window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null));
            const rawPwHolder = chart && chart._chartWidget && chart._chartWidget._paneWidgets;
            if (rawPwHolder && typeof rawPwHolder.subscribe === 'function' && !rawPwHolder._tvExecPwSub) {
                rawPwHolder._tvExecPwSub = true;
                try {
                    rawPwHolder.subscribe(() => {
                        ensurePaneDrawOrderPatched(ui);
                        scheduleExecCandleMarkersSync(ui);
                    });
                } catch (_) {}
            }
            const pws = _getChartPaneWidgets(chart);
            if (!Array.isArray(pws) || pws.length === 0) return false;
            const getSrcTicketRank = (src) => {
                if (!ui || !src || typeof ui._getAllChartGroupEntries !== 'function') return 0;
                const hovTicket = ui._hoveredOrderTicket != null ? String(ui._hoveredOrderTicket) : null;
                const editPend = ui._pendingTargetConfirm;
                const editTicket = (editPend && editPend.ticket != null) ? String(editPend.ticket) : null;
                const dragTicket = ui._draggingTargetTicket != null
                    ? String(ui._draggingTargetTicket)
                    : (ui._posDragSession && ui._posDragSession.pos && ui._posDragSession.pos.ticket != null ? String(ui._posDragSession.pos.ticket) : null);
                const activeT = editTicket ?? hovTicket ?? dragTicket;
                const activeEditSrc = editPend && editPend.lineObj && editPend.lineObj._line;
                const activeShiftSrc = editPend && editPend._shiftLineObj && editPend._shiftLineObj._line;
                const activeHovSrc = ui._hoveredLineAdapter && ui._hoveredLineAdapter._line;
                if (src === activeEditSrc || src === activeShiftSrc || src === activeHovSrc) return 3;
                if (activeT == null) return 0;
                for (const [t, data] of ui._getAllChartGroupEntries()) {
                    if (!data || data.destroyed || String(t) !== activeT) continue;
                    if (src === (data.posLine && data.posLine._line) || src === (data.line && data.line._line)) return 2;
                    if (src === (data.tpLine && data.tpLine._line)
                        || src === (data.slLine && data.slLine._line)
                        || src === (data.dynSlLine && data.dynSlLine._line)
                        || src === (data.projTpLine && data.projTpLine._line)
                        || src === (data.tpArmLine && data.tpArmLine._line)
                        || src === (data.slArmLine && data.slArmLine._line)) {
                        return 1;
                    }
                }
                return 0;
            };
            let hooked = false;
            for (const pw of pws) {
                if (!pw || pw._tvDrawOrderPatched || typeof pw._drawSources !== 'function') continue;
                pw._tvDrawOrderPatched = true;
                const origDrawSources = pw._drawSources;
                pw._drawSources = function (ctx, meta) {
                    const st = typeof this.state === 'function' ? this.state() : null;
                    const sbg = st && typeof st.sourcesByGroup === 'function' ? st.sourcesByGroup() : null;
                    const origTrading = sbg && typeof sbg.tradingSources === 'function' ? sbg.tradingSources : null;
                    const hadOwn = Boolean(sbg && Object.prototype.hasOwnProperty.call(sbg, 'tradingSources'));
                    let deferred = null;
                    if (origTrading) {
                        deferred = origTrading.call(sbg);
                        sbg.tradingSources = () => [];
                    }
                    try {
                        origDrawSources.apply(this, arguments);
                    } finally {
                        if (sbg && origTrading) {
                            if (hadOwn) sbg.tradingSources = origTrading;
                            else delete sbg.tradingSources;
                        }
                    }
                    const liveChart = window.tvWidget && (window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null));
                    const isMainPane = typeof this.containsMainSeries === 'function'
                        ? this.containsMainSeries()
                        : (this === (_getChartPaneWidgets(liveChart)[0] || pws[0]));
                    if (isMainPane) {
                        _drawExecCandleMarkersInPane(this, ctx, meta, ui || window.TradeUIInstance || window.TradeUI);
                    }
                    if (Array.isArray(deferred) && deferred.length > 0 && st) {
                        const skip = pw._tvSkipSet || (pw._tvSkipSet = new Set());
                        skip.clear();
                        try {
                            const mdl = typeof st.model === 'function' ? st.model() : null;
                            if (mdl) {
                                const lc = mdl.lineBeingCreated?.(); if (lc) skip.add(lc);
                                const le = mdl.lineBeingEdited?.(); if (le) skip.add(le);
                                const csm = mdl.customSourceBeingMoved?.(); if (csm) skip.add(csm);
                                const sbm = mdl.sourcesBeingMoved?.();
                                if (Array.isArray(sbm)) {
                                    for (let i = 0; i < sbm.length; i++) if (sbm[i]) skip.add(sbm[i]);
                                }
                            }
                        } catch (_) {}
                        let ordered = deferred;
                        if (ui && (ui._hoveredOrderTicket != null || ui._pendingTargetConfirm || ui._draggingTargetTicket != null || ui._posDragSession || ui._hoveredLineAdapter)) {
                            const rankMap = pw._tvRankMap || (pw._tvRankMap = new Map());
                            rankMap.clear();
                            for (let i = 0; i < deferred.length; i++) {
                                const s = deferred[i];
                                const rk = getSrcTicketRank(s);
                                if (rk > 0) rankMap.set(s, rk);
                            }
                            if (rankMap.size > 0) {
                                const buf = pw._tvOrderedBuf || (pw._tvOrderedBuf = []);
                                buf.length = deferred.length;
                                for (let i = 0; i < deferred.length; i++) buf[i] = deferred[i];
                                buf.sort((a, b) => (rankMap.get(a) || 0) - (rankMap.get(b) || 0));
                                ordered = buf;
                            }
                        }
                        for (let i = 0; i < ordered.length; i++) {
                            const src = ordered[i];
                            if (!src || typeof src.paneViews !== 'function') continue;
                            const pvs = src.paneViews(st);
                            if (!Array.isArray(pvs)) continue;
                            for (let j = 0; j < pvs.length; j++) {
                                const pv = pvs[j];
                                const rnd = pv && typeof pv.renderer === 'function' ? pv.renderer(meta) : null;
                                if (rnd && typeof rnd.drawBackground === 'function') {
                                    ctx.save();
                                    rnd.drawBackground(ctx, meta);
                                    ctx.restore();
                                }
                            }
                        }
                        for (let i = 0; i < ordered.length; i++) {
                            const src = ordered[i];
                            if (!src || skip.has(src) || typeof src.paneViews !== 'function') continue;
                            const pvs = src.paneViews(st);
                            if (!Array.isArray(pvs)) continue;
                            for (let j = 0; j < pvs.length; j++) {
                                const pv = pvs[j];
                                const rnd = pv && typeof pv.renderer === 'function' ? pv.renderer(meta) : null;
                                if (rnd && typeof rnd.draw === 'function') {
                                    ctx.save();
                                    rnd.draw(ctx, meta);
                                    ctx.restore();
                                }
                            }
                        }
                    }
                };
                hooked = true;
            }
            return hooked;
        } catch (_) {
            return false;
        }
    }

    function installPaneViewWatcher(ui) {
        if (!ui || ui._tvPaneViewWatcherInstalled) return;
        ui._tvPaneViewWatcherInstalled = true;
        ensurePaneDrawOrderPatched(ui);
        if (typeof ui._forceLineRedraw === 'function') {
            ui._forceLineRedraw = function (adapter) {
                if (!adapter) return;
                try {
                    if (typeof adapter.getText === 'function' && typeof adapter.setText === 'function') {
                        adapter.setText(adapter.getText());
                    }
                    const src = adapter._line;
                    if (src) {
                        let pv0 = null;
                        try {
                            const pv = typeof src.paneViews === 'function' ? src.paneViews() : null;
                            pv0 = pv && pv[0];
                        } catch (_) {}
                        const ch = window.tvWidget && (window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null));
                        const cw = ch && ch._chartWidget;
                        const mWrap = cw && typeof cw.model === 'function' ? cw.model() : (ch && typeof ch.model === 'function' ? ch.model() : null);
                        const activeModel = mWrap && typeof mWrap.model === 'function' ? mWrap.model() : mWrap;
                        const mdl = src._model || (typeof src.model === 'function' && src.model()) || (pv0 && pv0._model) || activeModel;
                        if (mdl) {
                            try { if (typeof mdl.updateSource === 'function') mdl.updateSource(src); } catch (_) {}
                            try { if (typeof mdl.lightUpdate === 'function') mdl.lightUpdate(); } catch (_) {}
                        }
                    }
                } catch (_) {}
            };
        }
        if (typeof ui._onPosLineDragStart === 'function' && !ui._tvDragStartEffWrapped) {
            const origDragStart = ui._onPosLineDragStart;
            ui._tvDragStartEffWrapped = true;
            ui._onPosLineDragStart = function () {
                const res = origDragStart.apply(this, arguments);
                const sess = this._posDragSession;
                if (sess && sess.pos && typeof this._getEffectiveTargetPrice === 'function') {
                    const effTp = this._getEffectiveTargetPrice(sess.pos, 'tp');
                    const effSl = this._getEffectiveTargetPrice(sess.pos, 'sl');
                    if (effTp > 0) sess.startTargetTp = effTp;
                    if (effSl > 0) sess.startTargetSl = effSl;
                }
                return res;
            };
        }
        installOrderActionTracer(ui);
        if (!ui._tvPoolDismissWrapped && typeof ui._dismissTargetConfirmBar === 'function') {
            const origDismissBar = ui._dismissTargetConfirmBar;
            ui._tvPoolDismissWrapped = true;
            ui._dismissTargetConfirmBar = function () {
                const pend = this._pendingTargetConfirm;
                const mtEnt = pend && pend.data && pend.data.isMergedTargetEntry ? pend.data : null;
                const res = origDismissBar.apply(this, arguments);
                if (mtEnt && !mtEnt.destroyed && typeof mtEnt._applyMergedTargetProps === 'function') {
                    mtEnt.lastPx = null;
                    mtEnt.lastTxt = null;
                    mtEnt.lastQty = null;
                    mtEnt.lastFreeLots = null;
                    mtEnt._applyMergedTargetProps();
                }
                return res;
            };
        }
        const wrapApply = (methodName, kind) => {
            const orig = ui[methodName];
            if (typeof orig !== 'function') return;
            ui[methodName] = function (line, item, data) {
                const res = orig.apply(this, arguments);
                if (kind === 'sl' || kind === 'tp') {
                    const pos = item || (data && data.pos);
                    const effLive = (pos && typeof this._getEffectiveTargetPrice === 'function') ? this._getEffectiveTargetPrice(pos, kind) : 0;
                    const expectedPx = kind === 'sl'
                        ? (data && data.pendingSlCancel ? effLive : (data && data.pendingSlPrice != null ? Number(data.pendingSlPrice) : effLive))
                        : (data && data.pendingTpCancel ? effLive : (data && data.pendingTpPrice != null ? Number(data.pendingTpPrice) : effLive));
                    let curLinePx = 0;
                    try {
                        curLinePx = (line && typeof line.getPrice === 'function' && line._line && !line._line._isDestroyed) ? Number(line.getPrice()) : NaN;
                    } catch (_) { curLinePx = NaN; }
                    if (line && line._line && !line._line._isDestroyed && expectedPx > 0 && !(curLinePx > 0)) {
                        try { line.setPrice(expectedPx); } catch (_) {}
                        if (data) {
                            if (kind === 'sl') data.lastSl = expectedPx;
                            else data.lastTp = expectedPx;
                        }
                        if (typeof this._forceLineRedraw === 'function') this._forceLineRedraw(line);
                    }
                } else if (kind === 'dyn') {
                    const rule = arguments[3] || (pos => (typeof this._getDynSlRule === 'function' ? this._getDynSlRule(pos && pos.ticket) : null))(item);
                    const dynPx = (data && data.pendingDynSlPrice != null) ? Number(data.pendingDynSlPrice) : Number((rule && rule.trigger_price) || 0);
                    let curDynPx = 0;
                    try {
                        curDynPx = (line && typeof line.getPrice === 'function' && line._line && !line._line._isDestroyed) ? Number(line.getPrice()) : NaN;
                    } catch (_) { curDynPx = NaN; }
                    if (line && line._line && !line._line._isDestroyed && dynPx > 0 && !(curDynPx > 0)) {
                        try { line.setPrice(dynPx); } catch (_) {}
                        if (data) data.lastDynSlPrice = dynPx;
                        if (typeof this._forceLineRedraw === 'function') this._forceLineRedraw(line);
                    }
                }
                if (line && data && !data.destroyed && !line._tvPaneWatched) {
                    line._tvPaneWatched = true;
                    ensurePaneDrawOrderPatched(this);
                    this._refreshOrderGroupHighlight();
                    this._scheduleLayoutOverlappingLines(40);
                    watchLinePaneViews(this, line, data, this._lineEpoch, () => orig.apply(this, [line, data.pos || data.ord || item, data, arguments[3]]));
                    scheduleExecCandleMarkersSync(this);
                }
                return res;
            };
        };
        wrapApply('applyPositionLineProperties', 'pos');
        wrapApply('applyPendingOrderLineProperties', 'ord');
        wrapApply('applySlOrderProperties', 'sl');
        wrapApply('applyTpOrderProperties', 'tp');
        wrapApply('applyDynSlOrderProperties', 'dyn');

        const hasCreatingLineInFlight = (inst) => {
            if (!inst) return false;
            if ((inst._tvInFlightLineCreates || 0) > 0) return true;
            if (inst.nativeLines) {
                for (const d of inst.nativeLines.values()) {
                    if (!d || d.destroyed) continue;
                    if (d.creatingPos || d.creatingTp || d.creatingSl || d.creatingDynSl
                        || d.creatingProjTp || d.creatingTpArm || d.creatingSlArm
                        || d.creatingTpDecoy || d.creatingSlDecoy || d.creatingDynSlDecoy) {
                        return true;
                    }
                }
            }
            if (inst.nativeOrderLines) {
                for (const d of inst.nativeOrderLines.values()) {
                    if (!d || d.destroyed) continue;
                    if (d.creating || d.creatingTp || d.creatingSl || d.creatingDynSl
                        || d.creatingProjTp || d.creatingTpDecoy || d.creatingSlDecoy || d.creatingDynSlDecoy) {
                        return true;
                    }
                }
            }
            if (inst._tvNativeExecShapes) {
                for (const ex of inst._tvNativeExecShapes.values()) {
                    if (ex && !ex.destroyed && ex.creating) return true;
                }
            }
            return false;
        };

        const ensureChartCreateTracked = (inst) => {
            try {
                const ch = window.tvWidget && (window.tvWidget.activeChart ? window.tvWidget.activeChart() : (window.tvWidget.chart ? window.tvWidget.chart() : null));
                if (!ch || ch._tvCreateLineTracked) return;
                ch._tvCreateLineTracked = true;
                for (const fnName of ['createPositionLine', 'createOrderLine', 'createExecutionShape']) {
                    if (typeof ch[fnName] !== 'function') continue;
                    const origCreate = ch[fnName].bind(ch);
                    ch[fnName] = function () {
                        inst._tvInFlightLineCreates = (inst._tvInFlightLineCreates || 0) + 1;
                        inst._tvLastLineCreateAt = Date.now();
                        try {
                            const p = origCreate.apply(this, arguments);
                            if (p && typeof p.then === 'function') {
                                return p.then(
                                    (line) => {
                                        inst._tvInFlightLineCreates = Math.max(0, (inst._tvInFlightLineCreates || 1) - 1);
                                        inst._tvLastLineCreateAt = Date.now();
                                        return line;
                                    },
                                    (err) => {
                                        inst._tvInFlightLineCreates = Math.max(0, (inst._tvInFlightLineCreates || 1) - 1);
                                        throw err;
                                    }
                                );
                            }
                            inst._tvInFlightLineCreates = Math.max(0, (inst._tvInFlightLineCreates || 1) - 1);
                            return p;
                        } catch (err) {
                            inst._tvInFlightLineCreates = Math.max(0, (inst._tvInFlightLineCreates || 1) - 1);
                            throw err;
                        }
                    };
                }
            } catch (_) {}
        };

        if (typeof ui.purgeOrphanedTradingLines === 'function' && !ui._tvPurgeGuardWrapped) {
            const origPurge = ui.purgeOrphanedTradingLines.bind(ui);
            ui._tvPurgeGuardWrapped = true;
            ui.purgeOrphanedTradingLines = function () {
                const inFlight = hasCreatingLineInFlight(this) || ((Date.now() - (this._tvLastLineCreateAt || 0)) < 350);
                if (inFlight) {
                    if (!this._tvDeferredPurgeTimer) {
                        this._tvDeferredPurgeTimer = setTimeout(() => {
                            this._tvDeferredPurgeTimer = null;
                            this.purgeOrphanedTradingLines?.();
                        }, 400);
                    }
                    return;
                }
                const tempExecKeys = [];
                try {
                    if (this._tvNativeExecShapes && this.nativeLines) {
                        let i = 0;
                        for (const ex of this._tvNativeExecShapes.values()) {
                            if (ex && !ex.destroyed && ex.shape) {
                                const k = `__tv_exec_guard_${i++}`;
                                tempExecKeys.push(k);
                                this.nativeLines.set(k, { destroyed: false, posLine: ex.shape });
                            }
                        }
                    }
                    return origPurge.apply(this, arguments);
                } finally {
                    if (tempExecKeys.length && this.nativeLines) {
                        for (let i = 0; i < tempExecKeys.length; i++) this.nativeLines.delete(tempExecKeys[i]);
                    }
                }
            };
        }

        const scrubDestroyedAdapters = (inst) => {
            try {
                const isDead = (ad) => Boolean(ad && ad._line && ad._line._isDestroyed);
                if (inst.nativeLines) {
                    for (const d of inst.nativeLines.values()) {
                        if (!d || d.destroyed) continue;
                        if (isDead(d.posLine)) { d.posLine = null; d.posConfigured = false; d.lastPrice = null; d.lastPnl = null; d.lastLots = null; d.lastPosThemeDark = undefined; }
                        if (isDead(d.tpLine)) { d.tpLine = null; d.tpConfigured = false; d.lastTp = null; d.lastTpText = null; d.lastTpLots = null; d.lastTpThemeDark = undefined; }
                        if (isDead(d.slLine)) { d.slLine = null; d.slConfigured = false; d.lastSl = null; d.lastSlText = null; d.lastSlLots = null; d.lastSlThemeDark = undefined; }
                        if (isDead(d.dynSlLine)) { d.dynSlLine = null; d.dynSlConfigured = false; d.lastDynSl = null; d.lastDynSlText = null; d.lastDynSlLots = null; d.lastDynSlThemeDark = undefined; }
                        if (isDead(d.projTpLine)) { d.projTpLine = null; d.projTpConfigured = false; d.lastProjTp = null; d.lastProjTpText = null; d.lastProjTpLots = null; d.lastProjTpThemeDark = undefined; }
                        if (isDead(d.tpArmLine)) { d.tpArmLine = null; d.tpArmConfigured = false; }
                        if (isDead(d.slArmLine)) { d.slArmLine = null; d.slArmConfigured = false; }
                    }
                }
                if (inst.nativeOrderLines) {
                    for (const d of inst.nativeOrderLines.values()) {
                        if (!d || d.destroyed) continue;
                        if (isDead(d.line)) { d.line = null; d.configured = false; d.lastOrderPrice = null; d.lastOrderThemeDark = undefined; }
                        if (isDead(d.tpLine)) { d.tpLine = null; d.tpConfigured = false; d.lastTp = null; }
                        if (isDead(d.slLine)) { d.slLine = null; d.slConfigured = false; d.lastSl = null; }
                        if (isDead(d.dynSlLine)) { d.dynSlLine = null; d.dynSlConfigured = false; d.lastDynSl = null; }
                        if (isDead(d.projTpLine)) { d.projTpLine = null; d.projTpConfigured = false; d.lastProjTp = null; }
                    }
                }
            } catch (_) {}
        };

        ensureChartCreateTracked(ui);

        if (typeof ui.clearAllNativeChartLines === 'function' && !ui._tvClearLineExecWrapped) {
            const origClearLines = ui.clearAllNativeChartLines.bind(ui);
            ui._tvClearLineExecWrapped = true;
            ui.clearAllNativeChartLines = function () {
                const res = origClearLines.apply(this, arguments);
                try { scheduleExecCandleMarkersSync(this); } catch (_) {}
                return res;
            };
        }

        if (typeof ui.syncNativeChartLines === 'function' && !ui._tvSyncLineRecoveryWrapped) {
            const origSync = ui.syncNativeChartLines.bind(ui);
            ui._tvSyncLineRecoveryWrapped = true;
            ui.syncNativeChartLines = function () {
                ensureChartCreateTracked(this);
                scrubDestroyedAdapters(this);
                const res = origSync.apply(this, arguments);
                try {
                    const now = Date.now();
                    let needRetry = false;
                    let missingPos = 0, missingOrd = 0;
                    if (this.nativeLines) {
                        for (const d of this.nativeLines.values()) {
                            if (!d || d.destroyed) continue;
                            if (!d.posLine) {
                                missingPos++;
                                if (!d.creatingPos) {
                                    needRetry = true;
                                } else {
                                    if (!d._creatingPosAt) d._creatingPosAt = now;
                                    else if (now - d._creatingPosAt > 2400) {
                                        d.creatingPos = false;
                                        d._creatingPosAt = 0;
                                        needRetry = true;
                                    }
                                }
                            } else {
                                d._creatingPosAt = 0;
                            }
                        }
                    }
                    if (this.nativeOrderLines) {
                        for (const d of this.nativeOrderLines.values()) {
                            if (!d || d.destroyed) continue;
                            if (!d.line) {
                                missingOrd++;
                                if (!d.creating) {
                                    needRetry = true;
                                } else {
                                    if (!d._creatingOrdAt) d._creatingOrdAt = now;
                                    else if (now - d._creatingOrdAt > 2400) {
                                        d.creating = false;
                                        d._creatingOrdAt = 0;
                                        needRetry = true;
                                    }
                                }
                            } else {
                                d._creatingOrdAt = 0;
                            }
                        }
                    }
                    if (needRetry && !this._tvMissingLineRetryTimer) {
                        window.TVDiag?.log?.('chart_lines', 'syncNativeChartLines_retry_queued', {
                            missingPos,
                            missingOrd,
                            posCount: this.nativeLines ? this.nativeLines.size : 0,
                            ordCount: this.nativeOrderLines ? this.nativeOrderLines.size : 0
                        });
                        this._tvMissingLineRetryTimer = setTimeout(() => {
                            this._tvMissingLineRetryTimer = null;
                            this.syncNativeChartLines();
                        }, 180);
                    }
                    scheduleExecCandleMarkersSync(this);
                } catch (_) {}
                return res;
            };
        }
    }

    try {
        const uiNow = window.TradeUIInstance || window.TradeUI;
        installPaneViewWatcher(uiNow);
        const docNow = uiNow && typeof uiNow._resolveIframeDoc === 'function' ? uiNow._resolveIframeDoc() : null;
        if (uiNow && docNow && !docNow._tvHoverScaleBound) bindIframeInteractions(uiNow, docNow);
        if (uiNow && typeof uiNow._getAllChartGroupEntries === 'function' && typeof uiNow._patchLineOrderIdCanvasRenderer === 'function') {
            for (const [ticket, d] of uiNow._getAllChartGroupEntries()) {
                if (!d || d.destroyed) continue;
                for (const [a, role] of [[d.posLine, 'main'], [d.line, 'main'], [d.tpLine, 'tp'], [d.slLine, 'sl'], [d.dynSlLine, 'sl'], [d.projTpLine, 'tp'], [d.tpArmLine, 'tp'], [d.slArmLine, 'sl']]) {
                    if (a) { uiNow._patchLineOrderIdCanvasRenderer(a, ticket, null, role); uiNow._forceLineRedraw?.(a); }
                }
            }
            if (uiNow._hoverPreview && uiNow._hoverPreview.line) {
                uiNow._patchLineOrderIdCanvasRenderer(uiNow._hoverPreview.line, '__HOVER_PREVIEW__', 1, 'main');
                uiNow._forceLineRedraw?.(uiNow._hoverPreview.line);
            }
        }
        if (uiNow) {
            scheduleExecCandleMarkersSync(uiNow, docNow);
            let bootPaneTries = 0;
            const bootEnsureExec = () => {
                if (!uiNow) return;
                const patched = ensurePaneDrawOrderPatched(uiNow);
                scheduleExecCandleMarkersSync(uiNow, docNow);
                if (!patched && ++bootPaneTries < 12) {
                    setTimeout(bootEnsureExec, 150);
                }
            };
            setTimeout(bootEnsureExec, 80);
        }
    } catch (_) {}
})();
