/**
 * Read-only Canvas2D weighted-average entry line(s) for Hedge & Hybrid modes.
 *
 * Design:
 *   - Netting mode: skipped (single native TradingView position line is already the average).
 *   - Hybrid mode (1-way): 1 dashed reference line when >= 2 open positions exist on symbol.
 *   - Hedge mode (2-way): separate BUY / SELL dashed lines for each side with >= 2 open positions.
 *   - Pending orders and drafts are excluded from weighted average price.
 *   - Pure Canvas2D inside TradingView's pane draw pass (zero hitTest/drag/DOM overhead).
 */
(function (globalScope) {
    'use strict';

    const MIN_LOTS = 1e-6;

    function cleanSymKey(sym) {
        const raw = String(sym || '').trim().toUpperCase();
        return raw.includes(':') ? raw.split(':').pop().trim() : raw;
    }

    function fmtLots(val) {
        const n = Number(val || 0);
        if (!Number.isFinite(n) || n <= 0) return '0';
        return String(Number(n.toFixed(4)));
    }

    function fmtPrice(val, decimals = 2) {
        const n = Number(val || 0);
        if (!Number.isFinite(n) || !(n > 0)) return '0';
        const d = Math.max(0, Math.min(8, Number.isFinite(Number(decimals)) ? Math.floor(Number(decimals)) : 2));
        try {
            return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
        } catch (_) {
            return n.toFixed(d);
        }
    }

    function isBuySide(typeVal) {
        const t = String(typeVal || '').toUpperCase();
        return t.includes('BUY') || t === 'LONG' || t === '1';
    }

    function readCleanAndViewport(dmDraw, win = globalScope) {
        const cleanState = dmDraw && (typeof dmDraw.getCleanChartState === 'function'
            ? dmDraw.getCleanChartState()
            : { active: Boolean(typeof dmDraw.isCleanChartMode === 'function' && dmDraw.isCleanChartMode()), toolActive: true });
        const innerW = (win && Number(win.innerWidth)) || 1200;
        const isCoarse = Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches);
        return { cleanState, isMobile: innerW <= 720 || isCoarse };
    }

    function resolveAvgLineAlpha(cleanState, opts = null) {
        const highlighted = Boolean(opts && opts.highlighted);
        const isMobile = Boolean(opts && opts.isMobile);
        if (cleanState && cleanState.active) {
            const activeEdit = Boolean(cleanState.crosshairHold || cleanState.toolPlacing || cleanState.toolEditing);
            if (activeEdit) return isMobile ? 0.20 : 0.25;
            return isMobile ? 0.30 : 0.40;
        }
        return highlighted ? 0.90 : 0.55;
    }

    function computeAvgEntrySummary(positions, opts = null) {
        const mode = String((opts && opts.executionMode) || '').toLowerCase();
        const out = { mode, lines: [], buy: null, sell: null, netBreakEven: null, netLots: 0 };
        if (mode === 'netting' || !Array.isArray(positions) || positions.length === 0) return out;
        const targetSym = cleanSymKey(opts && opts.currentSymbol);
        if (!targetSym) return out;
        const dec = (opts && Number.isFinite(Number(opts.decimals))) ? Math.floor(Number(opts.decimals)) : 2;
        const seenTickets = new Set();
        const buckets = {
            BUY: { count: 0, lots: 0, weightedSum: 0, pnl: 0 },
            SELL: { count: 0, lots: 0, weightedSum: 0, pnl: 0 }
        };

        for (let i = 0; i < positions.length; i++) {
            const p = positions[i];
            if (!p || p.isDraft || String(p.ticket || '') === '__DRAFT__') continue;
            if (cleanSymKey(p.symbol) !== targetSym) continue;
            const lots = Number(p.lots ?? p.volume ?? 0);
            const price = Number(p.open_price ?? p.price_open ?? p.price ?? 0);
            if (!(lots > MIN_LOTS) || !(price > 0)) continue;
            const tk = p.ticket != null ? String(p.ticket) : '';
            if (tk) {
                if (seenTickets.has(tk)) continue;
                seenTickets.add(tk);
            }
            const side = isBuySide(p.type ?? p.side) ? 'BUY' : 'SELL';
            const b = buckets[side];
            b.count += 1;
            b.lots += lots;
            b.weightedSum += lots * price;
            const pnl = Number(p.profit ?? p.pnl ?? 0);
            if (Number.isFinite(pnl)) b.pnl += pnl;
        }

        const buildEntry = (side, b) => {
            if (!b || b.count < 1 || !(b.lots > MIN_LOTS)) return null;
            const avgPrice = b.weightedSum / b.lots;
            const lotsRounded = Number(b.lots.toFixed(4));
            const sign = side === 'BUY' ? '+' : '-';
            const color = side === 'BUY' ? '#089981' : '#f23645';
            const priceText = fmtPrice(avgPrice, dec);
            return {
                side,
                count: b.count,
                lots: lotsRounded,
                avgPrice,
                priceText,
                color,
                label: `AVG ${sign}${fmtLots(lotsRounded)} \u00B7 ${priceText}`
            };
        };

        out.buy = buildEntry('BUY', buckets.BUY);
        out.sell = buildEntry('SELL', buckets.SELL);
        if (out.buy && out.buy.count >= 2) out.lines.push(out.buy);
        if (out.sell && out.sell.count >= 2) out.lines.push(out.sell);

        // Net hedge break-even (for tooltip summary only — never pollutes chart when near-zero net lots blow up)
        const netLots = buckets.BUY.lots - buckets.SELL.lots;
        out.netLots = Number(netLots.toFixed(4));
        if (buckets.BUY.count >= 1 && buckets.SELL.count >= 1 && Math.abs(netLots) > MIN_LOTS) {
            const be = (buckets.BUY.weightedSum - buckets.SELL.weightedSum) / netLots;
            if (Number.isFinite(be) && be > 0) {
                out.netBreakEven = {
                    price: be,
                    priceText: fmtPrice(be, dec),
                    netLots: out.netLots
                };
            }
        }
        return out;
    }

    function collectOpenPositionsFromUi(ui) {
        if (!ui) return [];
        if (Array.isArray(ui.positions) && ui.positions.length > 0) return ui.positions;
        if (ui.nativeLines && typeof ui.nativeLines.values === 'function') {
            const arr = [];
            for (const d of ui.nativeLines.values()) {
                if (d && !d.destroyed && d.pos) arr.push(d.pos);
            }
            return arr;
        }
        return [];
    }

    function computeSummaryForUi(ui) {
        if (!ui || !ui.currentSymbol) return { mode: '', lines: [], buy: null, sell: null, netBreakEven: null, netLots: 0 };
        const te = globalScope.TradingEngine;
        const mode = (te && typeof te.getExecutionMode === 'function') ? te.getExecutionMode(ui.currentSymbol) : 'netting';
        if (String(mode || '').toLowerCase() === 'netting') {
            return { mode: 'netting', lines: [], buy: null, sell: null, netBreakEven: null, netLots: 0 };
        }
        const decimals = typeof ui._getSymbolDecimals === 'function' ? ui._getSymbolDecimals(ui.currentSymbol) : 2;
        return computeAvgEntrySummary(collectOpenPositionsFromUi(ui), {
            currentSymbol: ui.currentSymbol,
            executionMode: mode,
            decimals
        });
    }

    function formatTooltipText(summary) {
        if (!summary) return '';
        const parts = [];
        for (let i = 0; i < (summary.lines || []).length; i++) {
            const l = summary.lines[i];
            parts.push(`${l.side} ${l.label} (\u00D7${l.count})`);
        }
        if (summary.netBreakEven) {
            const nl = summary.netBreakEven.netLots;
            parts.push(`Net BE ${nl >= 0 ? '+' : ''}${fmtLots(Math.abs(nl))}${nl < 0 ? 'S' : 'B'} @ ${summary.netBreakEven.priceText}`);
        }
        return parts.join(' | ');
    }

    function findClearBadgeX(ui, startX, by, bw, bh, paneW) {
        if (!ui || typeof ui._getAllChartGroupEntries !== 'function' || typeof ui._getLineCanvasHitMetrics !== 'function') return startX;
        const rects = [];
        const entries = ui._getAllChartGroupEntries();
        for (let i = 0; i < entries.length; i++) {
            const d = entries[i] && entries[i][1];
            if (!d || d.destroyed) continue;
            const ads = [d.posLine, d.line, d.tpLine, d.slLine, d.dynSlLine, d.tpArmLine, d.slArmLine];
            for (let j = 0; j < ads.length; j++) {
                const ad = ads[j];
                if (!ad || (Number.isFinite(ad._tvGroupOpacity) && ad._tvGroupOpacity <= 0.01)) continue;
                const m = ui._getLineCanvasHitMetrics(ad);
                const c = m && m.cache;
                if (!c || !Number.isFinite(c.left) || !Number.isFinite(c.right) || !Number.isFinite(c.top) || !Number.isFinite(c.bottom)) continue;
                const rLeft = Number.isFinite(c._tvTargetLeft) ? Math.min(c.left, c._tvTargetLeft) : c.left;
                const rRight = Number.isFinite(c._tvTargetRight) ? Math.max(c.right, c._tvTargetRight) : c.right;
                const rTop = Number.isFinite(c._tvTargetTop) ? Math.min(c.top, c._tvTargetTop) : c.top;
                const rBottom = Number.isFinite(c._tvTargetBottom) ? Math.max(c.bottom, c._tvTargetBottom) : c.bottom;
                if (by < rBottom + 3 && (by + bh) > rTop - 3) {
                    rects.push({ left: rLeft, right: rRight });
                }
            }
        }
        let bx = startX;
        for (let step = 0; step < 6; step++) {
            let hit = null;
            for (let k = 0; k < rects.length; k++) {
                const rc = rects[k];
                if (bx < rc.right + 6 && (bx + bw) > rc.left - 6) {
                    if (!hit || rc.right > hit.right) hit = rc;
                }
            }
            if (!hit) return (bx + bw <= paneW - 12) ? bx : -1;
            bx = Math.ceil(hit.right + 8);
            if (bx + bw > paneW - 12) return -1;
        }
        return -1;
    }

    function drawInPane(ctx, meta, axes, ui, paneW, paneH) {
        try {
            if (!ctx || !axes || !ui || !(paneW > 40) || !(paneH > 40)) return false;
            const { ps, firstVal } = axes;
            if (!ps || typeof ps.priceToCoordinate !== 'function' || !Number.isFinite(firstVal)) return false;
            const summary = computeSummaryForUi(ui);
            if (!summary.lines.length) return false;

            const { cleanState, isMobile } = readCleanAndViewport(globalScope.TVDraftOrderModes, globalScope);
            const alpha = resolveAvgLineAlpha(cleanState, { isMobile, highlighted: Boolean(ui._tvHighlightAvgEntry) });
            if (!(alpha > 0.01)) return false;

            const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
            const curScaleX = (m && Number.isFinite(m.a) && m.a > 0) ? m.a : 1;
            const cv = ctx.canvas;
            const ratio = (meta && Number(meta.pixelRatio) > 0)
                ? Number(meta.pixelRatio)
                : ((meta && Number(meta.horizontalPixelRatio) > 0)
                    ? Number(meta.horizontalPixelRatio)
                    : ((cv && cv.clientWidth > 0) ? (cv.width / cv.clientWidth) : (globalScope.devicePixelRatio || 1)));
            const adjScale = curScaleX > 0 ? (ratio / curScaleX) : 1;
            const isDark = Boolean(ui.getTheme && ui.getTheme().isDark);

            ctx.save();
            if (Math.abs(adjScale - 1) > 0.02) ctx.scale(adjScale, adjScale);
            ctx.beginPath();
            ctx.rect(0, 0, paneW, paneH);
            ctx.clip();

            const drawnBadgeYs = [];
            const bh = 17;
            ctx.font = '700 10px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif';
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';

            for (let i = 0; i < summary.lines.length; i++) {
                const line = summary.lines[i];
                const rawY = Number(ps.priceToCoordinate(line.avgPrice, firstVal));
                if (!Number.isFinite(rawY) || rawY < -4 || rawY > paneH + 4) continue;
                const y = Math.round(rawY) + 0.5;

                // 1. Subtle dashed horizontal reference line (always click-through)
                ctx.save();
                ctx.globalAlpha *= alpha;
                ctx.strokeStyle = line.color;
                ctx.lineWidth = ui._tvHighlightAvgEntry ? 1.4 : 1;
                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                ctx.moveTo(0, y);
                ctx.lineTo(paneW, y);
                ctx.stroke();
                ctx.restore();

                // 2. Compact left-edge badge (skip badge if overlapping any order card or out of vertical safe zone)
                const tw = Math.ceil(ctx.measureText(line.label).width);
                const bw = tw + 12;
                let by = Math.round(rawY - bh / 2);
                if (by < 24 || by + bh > paneH - 22) continue;
                for (let k = 0; k < drawnBadgeYs.length; k++) {
                    if (Math.abs(by - drawnBadgeYs[k]) < bh + 3) {
                        by = drawnBadgeYs[k] + (by >= drawnBadgeYs[k] ? (bh + 3) : -(bh + 3));
                    }
                }
                if (by < 24 || by + bh > paneH - 22) continue;
                const bx = findClearBadgeX(ui, 8, by, bw, bh, paneW);
                if (bx < 0) continue;
                drawnBadgeYs.push(by);

                const bgAlpha = ui._tvHighlightAvgEntry ? 0.96 : 0.90;
                const badgeAlpha = Math.min(1, alpha + 0.30);
                ctx.save();
                ctx.globalAlpha *= badgeAlpha;
                ctx.fillStyle = isDark ? `rgba(30, 34, 45, ${bgAlpha})` : `rgba(255, 255, 255, ${bgAlpha})`;
                ctx.strokeStyle = line.color;
                ctx.lineWidth = 1;
                const r = 4;
                ctx.beginPath();
                ctx.moveTo(bx + r, by + 0.5);
                ctx.lineTo(bx + bw - r, by + 0.5);
                ctx.arcTo(bx + bw, by + 0.5, bx + bw, by + r + 0.5, r);
                ctx.lineTo(bx + bw, by + bh - r - 0.5);
                ctx.arcTo(bx + bw, by + bh - 0.5, bx + bw - r, by + bh - 0.5, r);
                ctx.lineTo(bx + r, by + bh - 0.5);
                ctx.arcTo(bx, by + bh - 0.5, bx, by + bh - r - 0.5, r);
                ctx.lineTo(bx, by + r + 0.5);
                ctx.arcTo(bx, by + 0.5, bx + r, by + 0.5, r);
                ctx.closePath();
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = line.color;
                ctx.fillText(line.label, bx + 6, by + bh / 2 + 0.5);
                ctx.restore();
            }

            ctx.restore();
            return true;
        } catch (_) {
            return false;
        }
    }

    globalScope.TVAvgEntryLine = {
        cleanSymKey,
        fmtLots,
        fmtPrice,
        resolveAvgLineAlpha,
        computeAvgEntrySummary,
        computeSummaryForUi,
        formatTooltipText,
        findClearBadgeX,
        drawInPane
    };
})(typeof window !== 'undefined' ? window : globalThis);
