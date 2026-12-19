/**
 * Pure Canvas2D order/position card path geometry, icons, consolidated PnL formatting,
 * mixed Buy/Sell card rendering, and hover animation helpers extracted from hover_price_scale.js.
 */
(function (globalScope) {
    'use strict';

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
        ctx.moveTo(-1.8, -5.2);
        ctx.lineTo(1.8, -5.2);
        ctx.moveTo(-4.8, -3.5);
        ctx.lineTo(4.8, -3.5);
        ctx.moveTo(-3.6, -3.5);
        ctx.lineTo(-2.9, 4.4);
        ctx.arcTo(-2.8, 5.2, -1.9, 5.2, 0.9);
        ctx.lineTo(1.9, 5.2);
        ctx.arcTo(2.8, 5.2, 2.9, 4.4, 0.9);
        ctx.lineTo(3.6, -3.5);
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
        ctx.moveTo(cx - halfW, cy - offY);
        ctx.lineTo(cx + halfW, cy - offY);
        ctx.moveTo(cx + halfW - 2.3, cy - offY - 2.1);
        ctx.lineTo(cx + halfW, cy - offY);
        ctx.lineTo(cx + halfW - 2.3, cy - offY + 2.1);
        ctx.moveTo(cx + halfW, cy + offY);
        ctx.lineTo(cx - halfW, cy + offY);
        ctx.moveTo(cx - halfW + 2.3, cy + offY - 2.1);
        ctx.lineTo(cx - halfW, cy + offY);
        ctx.lineTo(cx - halfW + 2.3, cy + offY + 2.1);
        ctx.stroke();
        ctx.restore();
    }

    function formatConsolidatedPnl(val, cSymOverride = null) {
        const cSym = cSymOverride || ((globalScope.TradeUI && typeof globalScope.TradeUI._getCurrencySymbol === 'function') ? globalScope.TradeUI._getCurrencySymbol() : '$');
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

    function extractFontFamily(fontStr) {
        const s = String(fontStr || '').trim();
        const stripped = s.replace(/^(?:(?:bold|bolder|lighter|italic|oblique|normal|\d{3})\s+)*\d+(?:\.\d+)?(?:px|pt|em|rem)\s*/i, '').trim();
        return stripped || "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
    }

    function getMixedCardRowLabels(mix) {
        if (!mix) return null;
        const bQty = `+${mix.buyLots}`;
        const sQty = `-${mix.sellLots}`;
        const bCnt = mix.buyCount || 0;
        const sCnt = mix.sellCount || 0;
        const totCnt = mix.count || (bCnt + sCnt);
        const showBuyPnl = !mix.isPending && (mix.buyExec == null || mix.buyExec > 0);
        const showSellPnl = !mix.isPending && (mix.sellExec == null || mix.sellExec > 0);
        const totVal = mix.totalPnl != null ? Number(mix.totalPnl) : (Number(mix.buyPnl || 0) + Number(mix.sellPnl || 0));
        const showTotal = Boolean(showBuyPnl || showSellPnl);
        return {
            bQty,
            sQty,
            bTitle: `×${bCnt}`,
            sTitle: `×${sCnt}`,
            bPnl: showBuyPnl ? formatConsolidatedPnl(mix.buyPnl) : '',
            sPnl: showSellPnl ? formatConsolidatedPnl(mix.sellPnl) : '',
            bPnlCol: Number(mix.buyPnl || 0) >= 0 ? '#089981' : '#f23645',
            sPnlCol: Number(mix.sellPnl || 0) >= 0 ? '#089981' : '#f23645',
            sumCount: `×${totCnt}`,
            sumPnl: showTotal ? formatConsolidatedPnl(totVal) : 'LIMIT',
            sumPnlCol: showTotal ? (totVal >= 0 ? '#089981' : '#f23645') : '#787b86',
            showTotal,
        };
    }

    function drawMixedTwoLineLeftAndBody(ctx, { bx, by, bw, bh, xQty, qtyW, xBody, bodyW, top, h, rad, tipW, isOrder, isDark, mix, baseFont, qtyFont, squeezeTier = 0 }) {
        const ml = getMixedCardRowLabels(mix);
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

    const perfNow = () => ((typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now());

    function stepCardHoverAnim(mgr, la, targetHover) {
        if (!la) return targetHover ? 1 : 0;
        if (mgr && mgr._tvDisableHoverAnim) {
            la._tvHoverTarget = targetHover ? 1 : 0;
            la._tvHoverProg = la._tvHoverTarget;
            return la._tvHoverProg;
        }
        const tgt = targetHover ? 1 : 0;
        const now = perfNow();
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
                        const ts = perfNow();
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
    function getCardMeasureCtx() {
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

    globalScope.TVCanvasCardShapes = {
        computeOrderLineLoc,
        buildRoundRectPath,
        buildChevronTagPath,
        buildCardOuterPath,
        drawCrossIcon,
        drawReverseIcon,
        formatConsolidatedPnl,
        extractFontFamily,
        getMixedCardRowLabels,
        drawMixedTwoLineLeftAndBody,
        stepCardHoverAnim,
        getCardMeasureCtx
    };
})(typeof window !== 'undefined' ? window : globalThis);
