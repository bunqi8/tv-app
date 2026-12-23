/**
 * TradingView-Style Spotlight Renderer (`window.TVChainSpotlightDraw`)
 * ---------------------------------------------------------------------
 * Draws ONE focused (hovered or pinned) trade chain cleanly with ZERO overlap:
 *   1. Subtle vertical span tint + smart non-overlapping START/END header pill
 *      (merges into one compact centered pill on narrow chains).
 *   2. Translucent Risk (red) & Reward (green) position boxes spanning at least
 *      92px wide so even 1-bar trades are immediately readable as BUY vs SELL.
 *   3. Clean right-side pill stack with vertical anti-collision spacing:
 *      `SL`, `BE TRIG` / `BE HIT`, `BUY/SELL`, and `TP` / `TP→BE`.
 *   4. Leg vectors (`E1`, `E2`, ...) + single compact outcome badge.
 */
(function (root) {
    'use strict';

    function roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
        ctx.closePath();
    }

    function resolvePillYs(items, minY, maxY, minGap) {
        items.sort((a, b) => a.y - b.y);
        for (let i = 0; i < items.length; i++) {
            items[i].ry = Math.max(minY, Math.min(maxY, items[i].y));
        }
        for (let i = 1; i < items.length; i++) {
            if (items[i].ry - items[i - 1].ry < minGap) items[i].ry = items[i - 1].ry + minGap;
        }
        if (items.length && items[items.length - 1].ry > maxY) {
            items[items.length - 1].ry = maxY;
            for (let i = items.length - 2; i >= 0; i--) {
                if (items[i + 1].ry - items[i].ry < minGap) items[i].ry = items[i + 1].ry - minGap;
            }
        }
        for (let i = 0; i < items.length; i++) {
            if (items[i].ry < minY) items[i].ry = minY;
        }
        return items;
    }

    function drawPointGlyph(ctx, pt, x, y, opts = {}) {
        if (!pt || !Number.isFinite(x) || !Number.isFinite(y)) return;
        const hot = Boolean(opts.hot);
        const sel = Boolean(opts.selected);
        const isDark = Boolean(opts.isDark);
        const outline = isDark ? '#0f172a' : '#ffffff';
        const r = sel ? 5.6 : (hot ? 4.8 : 3.8);
        ctx.save();
        if (sel) {
            if (typeof ctx.arc === 'function') {
                ctx.beginPath(); ctx.arc(x, y, r + 5.5, 0, Math.PI * 2);
                ctx.fillStyle = pt.color; ctx.globalAlpha = 0.22; ctx.fill();
                ctx.beginPath(); ctx.arc(x, y, r + 3.2, 0, Math.PI * 2);
                ctx.strokeStyle = pt.color; ctx.globalAlpha = 0.96; ctx.lineWidth = 1.8; ctx.stroke();
            }
            ctx.globalAlpha = 1;
        }
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (pt.kind === 'LONG') {
            ctx.beginPath(); ctx.moveTo(x, y - r - 1.5); ctx.lineTo(x - r - 0.8, y + r); ctx.lineTo(x + r + 0.8, y + r); ctx.closePath();
            ctx.fillStyle = pt.color; ctx.fill(); ctx.strokeStyle = outline; ctx.lineWidth = 1.2; ctx.stroke();
        } else if (pt.kind === 'SHORT') {
            ctx.beginPath(); ctx.moveTo(x, y + r + 1.5); ctx.lineTo(x - r - 0.8, y - r); ctx.lineTo(x + r + 0.8, y - r); ctx.closePath();
            ctx.fillStyle = pt.color; ctx.fill(); ctx.strokeStyle = outline; ctx.lineWidth = 1.2; ctx.stroke();
        } else if (pt.kind === 'SL') {
            const d = r + 0.3;
            ctx.beginPath(); ctx.moveTo(x - d, y - d); ctx.lineTo(x + d, y + d); ctx.moveTo(x + d, y - d); ctx.lineTo(x - d, y + d);
            ctx.strokeStyle = outline; ctx.lineWidth = 3.6; ctx.stroke();
            ctx.strokeStyle = pt.color; ctx.lineWidth = 2; ctx.stroke();
        } else if (pt.kind === 'SETUP') {
            const d = r + 0.6;
            ctx.beginPath(); ctx.moveTo(x - d, y); ctx.lineTo(x + d, y); ctx.moveTo(x, y - d); ctx.lineTo(x, y + d);
            ctx.strokeStyle = outline; ctx.lineWidth = 3.4; ctx.stroke();
            ctx.strokeStyle = pt.color; ctx.lineWidth = 1.8; ctx.stroke();
        } else if (typeof ctx.arc === 'function') {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fillStyle = pt.kind === 'BE_SPLIT' || pt.kind === 'BE_SHIFT' ? outline : pt.color; ctx.fill();
            ctx.strokeStyle = pt.kind === 'BE_SPLIT' || pt.kind === 'BE_SHIFT' ? pt.color : outline;
            ctx.lineWidth = pt.kind === 'BE_SPLIT' || pt.kind === 'BE_SHIFT' ? 2 : 1.2; ctx.stroke();
        }
        ctx.restore();
    }

    function drawPointCallout(ctx, pt, x, y, plotW, railTop, isDark, fontBase) {
        if (!pt || !Number.isFinite(x) || !Number.isFinite(y)) return;
        ctx.save();
        ctx.globalAlpha = 0.98;
        ctx.font = `700 9px ${fontBase}`;
        const txt = `${pt.glyph} ${pt.title}${pt.price > 0 ? ` · ${pt.price.toFixed(2)}` : ''} — ${pt.role}`;
        const tw = Math.ceil(ctx.measureText(txt).width) + 14;
        const th = 18;
        const preferAbove = y > 96;
        const cy = Math.max(52, Math.min(railTop - th - 6, preferAbove ? (y - th - 14) : (y + 14)));
        const cx = Math.max(4, Math.min(plotW - tw - 4, x - tw * 0.5));
        ctx.strokeStyle = pt.color; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.moveTo(x, y + (preferAbove ? -9 : 9)); ctx.lineTo(Math.max(cx + 8, Math.min(cx + tw - 8, x)), preferAbove ? (cy + th) : cy); ctx.stroke();
        ctx.fillStyle = isDark ? 'rgba(15,23,42,0.95)' : 'rgba(255,255,255,0.97)';
        roundRect(ctx, cx, cy, tw, th, 4.5); ctx.fill();
        ctx.strokeStyle = pt.color; ctx.lineWidth = 1.4; roundRect(ctx, cx, cy, tw, th, 4.5); ctx.stroke();
        ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(txt, cx + 7, cy + th * 0.5 + 0.3);
        ctx.restore();
    }

    function drawSpotlight(ctx, opts) {
        const {
            ch, M, sdMath, ps, fv, ts, items, stepSec, lastIdx,
            resolveXMs, sx, ex, startClipped, endClipped, plotW, railTop,
            isDark, curSym, fontBase, selectedPointIdx, chainPoints,
        } = opts;
        if (!ch || !M || !sdMath) return;
        const isShort = ch.dir === 'SHORT';
        const firstLeg = ch.legs && ch.legs[0] ? ch.legs[0] : null;
        const entryPx = firstLeg ? Number(firstLeg.ep || 0) : 0;
        const yEntry = entryPx > 0 ? sdMath.clampCoord(ps.priceToCoordinate(entryPx, fv), 16000) : NaN;
        const ySl = ch.sl > 0 ? sdMath.clampCoord(ps.priceToCoordinate(ch.sl, fv), 16000) : NaN;
        const tpDraw = ch.tp > 0 ? ch.tp : 0;
        const yTp = tpDraw > 0 ? sdMath.clampCoord(ps.priceToCoordinate(tpDraw, fv), 16000) : NaN;
        const yOrigTp = (ch.beMoved && ch.origTp > 0) ? sdMath.clampCoord(ps.priceToCoordinate(ch.origTp, fv), 16000) : NaN;
        const yBe = ch.beTrigger > 0 ? sdMath.clampCoord(ps.priceToCoordinate(ch.beTrigger, fv), 16000) : NaN;

        const minBoxW = 92;
        const bx1 = sx;
        const bx2 = Math.min(plotW - 4, Math.max(ex, bx1 + minBoxW));
        const boxW = Math.max(24, bx2 - bx1);

        ctx.save();
        // 1. Subtle vertical span tint + START / END bookends
        ctx.globalAlpha = isDark ? 0.055 : 0.04;
        ctx.fillStyle = isShort ? '#ef4444' : '#10b981';
        ctx.fillRect(sx, 0, Math.max(2, ex - sx), railTop);

        ctx.globalAlpha = 0.72;
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = isShort ? '#dc2626' : '#059669';
        if (!startClipped) { ctx.beginPath(); ctx.moveTo(sx + 0.5, 48); ctx.lineTo(sx + 0.5, railTop); ctx.stroke(); }
        if (!endClipped) { ctx.beginPath(); ctx.moveTo(ex - 0.5, 48); ctx.lineTo(ex - 0.5, railTop); ctx.stroke(); }
        ctx.setLineDash([]);

        // Non-overlapping top span + explicit status pill (RUNNING / TP HIT / SL HIT / BE HIT / WAITING)
        ctx.globalAlpha = 0.97;
        ctx.font = `700 8.5px ${fontBase}`;
        const sideLbl = isShort ? 'SELL' : 'BUY';
        const spanCol = isShort ? '#dc2626' : '#059669';
        const stInfo = typeof M.getChainStatusInfo === 'function'
            ? M.getChainStatusInfo(ch, curSym)
            : { short: ch.isOpen ? 'RUNNING' : (ch.outcome || 'CLOSED'), label: ch.isOpen ? 'RUNNING' : (ch.outcome || 'CLOSED'), color: spanCol };
        const endTxt = ch.isOpen ? (ch.outcome === 'WAIT' ? 'WAITING' : 'RUNNING') : M.formatShortTs(ch.endMs);
        const topY = plotW < 460 ? 50 : 31;
        if (ex - sx >= 225 && !startClipped && !endClipped) {
            const sTxt = `${sideLbl} · ${M.formatShortTs(ch.startMs)}`;
            const eTxt = stInfo.label;
            const sw = Math.ceil(ctx.measureText(sTxt).width) + 10;
            const ew = Math.ceil(ctx.measureText(eTxt).width) + 10;
            const sbx = Math.max(2, Math.min(plotW - sw, sx + 2));
            const ebx = Math.max(sbx + sw + 4, Math.min(plotW - ew, ex - ew - 2));
            const sTopY = (plotW >= 640 && sbx < 360) ? 104 : topY; // clear top-left floating order panel on desktop
            ctx.fillStyle = spanCol; roundRect(ctx, sbx, sTopY, sw, 15, 3.5); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(sTxt, sbx + 5, sTopY + 8);
            ctx.fillStyle = stInfo.color; roundRect(ctx, ebx, topY, ew, 15, 3.5); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.fillText(eTxt, ebx + 5, topY + 8);
        } else {
            const durTxt = M.formatDuration(ch.endMs - ch.startMs);
            const mTxt = plotW < 420 ? `${sideLbl} · ${stInfo.label} (${durTxt})` : `${sideLbl} · ${stInfo.label} · ${M.formatShortTs(ch.startMs)} → ${endTxt} (${durTxt})`;
            const mw = Math.ceil(ctx.measureText(mTxt).width) + 12;
            const mx = Math.max(2, Math.min(plotW - mw, ((sx + ex) * 0.5) - mw * 0.5));
            ctx.fillStyle = stInfo.color; roundRect(ctx, mx, topY, mw, 15, 4); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(mTxt, mx + 6, topY + 8);
        }

        // 2. TradingView-style Risk (Red) & Reward (Green) shaded position boxes
        const clipY = (y) => Math.max(48, Math.min(railTop - 6, y));
        if (Number.isFinite(yEntry)) {
            if (Number.isFinite(ySl)) {
                const top = clipY(Math.min(yEntry, ySl)), bot = clipY(Math.max(yEntry, ySl));
                if (bot - top > 2) {
                    ctx.globalAlpha = isDark ? 0.16 : 0.10;
                    ctx.fillStyle = '#ef4444';
                    ctx.fillRect(bx1, top, boxW, bot - top);
                    ctx.globalAlpha = 0.65;
                    ctx.strokeStyle = '#dc2626';
                    ctx.lineWidth = 1;
                    ctx.strokeRect(bx1 + 0.5, top + 0.5, boxW - 1, bot - top - 1);
                }
            }
            const rwdY = Number.isFinite(yOrigTp) ? yOrigTp : yTp;
            if (Number.isFinite(rwdY)) {
                const top = clipY(Math.min(yEntry, rwdY)), bot = clipY(Math.max(yEntry, rwdY));
                if (bot - top > 2) {
                    ctx.globalAlpha = ch.beMoved ? (isDark ? 0.08 : 0.05) : (isDark ? 0.16 : 0.10);
                    ctx.fillStyle = '#10b981';
                    ctx.fillRect(bx1, top, boxW, bot - top);
                    ctx.globalAlpha = ch.beMoved ? 0.45 : 0.7;
                    ctx.strokeStyle = '#059669';
                    ctx.lineWidth = 1;
                    if (ch.beMoved) ctx.setLineDash([3, 3]);
                    ctx.strokeRect(bx1 + 0.5, top + 0.5, boxW - 1, bot - top - 1);
                    ctx.setLineDash([]);
                }
            }
        }

        // 3. Level lines + anti-collision right-side pills (`SL`, `BE`, `BUY/SELL`, `TP`)
        const pills = [];
        const addLevel = (yRaw, col, text, dash) => {
            if (!Number.isFinite(yRaw) || yRaw < 2 || yRaw > railTop + 14) return;
            const yLine = Math.max(2, Math.min(railTop - 2, yRaw));
            ctx.globalAlpha = 0.92;
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.2;
            ctx.setLineDash(dash || [4, 3]);
            ctx.beginPath(); ctx.moveTo(bx1, Math.round(yLine) + 0.5); ctx.lineTo(bx2, Math.round(yLine) + 0.5); ctx.stroke();
            ctx.setLineDash([]);
            pills.push({ y: yLine, ry: yLine, col, text });
        };
        const rr = typeof M.computeRiskReward === 'function' ? M.computeRiskReward(ch) : null;
        if (Number.isFinite(ySl)) addLevel(ySl, '#dc2626', `SL ${ch.sl.toFixed(2)}${rr?.slDistTxt ? ` (${rr.slDistTxt})` : ''}`, [4, 3]);
        if (Number.isFinite(yEntry)) addLevel(yEntry, isShort ? '#b91c1c' : '#047857', `${sideLbl} ${entryPx.toFixed(2)}${rr?.rrTxt ? ` · R:R ${rr.rrTxt}${rr.origRrTxt ? ` (was ${rr.origRrTxt})` : ''}` : ''}`, []);
        if (Number.isFinite(yTp)) {
            addLevel(yTp, ch.beMoved ? '#d97706' : '#059669', ch.beMoved ? `TP→BE ${tpDraw.toFixed(2)}` : `TP ${tpDraw.toFixed(2)}${rr?.tpDistTxt ? ` (${rr.tpDistTxt})` : ''}`, [4, 3]);
        }
        if (Number.isFinite(yOrigTp) && Math.abs(ch.origTp - tpDraw) > 1e-6) {
            addLevel(yOrigTp, '#64748b', `ORIG TP ${ch.origTp.toFixed(2)}${rr?.origTpDistTxt ? ` (${rr.origTpDistTxt})` : ''}`, [2, 3]);
        }
        if (Number.isFinite(yBe)) {
            addLevel(yBe, '#d97706', ch.beMoved ? `BE ARMED ${ch.beTrigger.toFixed(2)}` : `BE TRIG ${ch.beTrigger.toFixed(2)} → Entry`, [2, 3]);
        }
        if (pills.length) {
            ctx.font = `700 9px ui-monospace,SFMono-Regular,Menlo,monospace`;
            const minPillY = Math.min(topY + 22, Math.max(topY + 14, railTop - pills.length * 16 - 68));
            const maxPillY = Math.max(minPillY + 16, railTop - (plotW < 420 ? 64 : 78));
            resolvePillYs(pills, minPillY, maxPillY, 16);
            for (let i = 0; i < pills.length; i++) {
                const pl = pills[i];
                const pw = Math.ceil(ctx.measureText(pl.text).width) + 10;
                const px = (bx2 + pw + 6 <= plotW) ? (bx2 + 4) : (bx1 - pw - 4 >= 2 ? bx1 - pw - 4 : Math.max(2, plotW - pw - 2));
                ctx.globalAlpha = 0.96;
                if (Math.abs(pl.ry - pl.y) > 2) {
                    const lx = px >= bx2 ? bx2 : (px + pw <= bx1 ? bx1 : px);
                    if (lx !== px) { ctx.strokeStyle = pl.col; ctx.lineWidth = 0.8; ctx.beginPath(); ctx.moveTo(lx, pl.y); ctx.lineTo(px >= bx2 ? px : px + pw, pl.ry); ctx.stroke(); }
                }
                ctx.fillStyle = pl.col; roundRect(ctx, px, pl.ry - 7, pw, 14, 3.5); ctx.fill();
                ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
                ctx.fillText(pl.text, px + 5, pl.ry + 0.3);
            }
        }

        // 4. Connected leg vectors (`E1`, `E2`, ...) + entry/exit markers (bounded & viewport-culled)
        const drawLegs = typeof M.sampleVisibleLegs === 'function' ? M.sampleVisibleLegs(ch.legs, 60) : (Array.isArray(ch.legs) ? ch.legs.slice(0, 60) : []);
        let lastLeg = null;
        for (let k = 0; k < drawLegs.length; k++) {
            const lg = drawLegs[k];
            const x1 = resolveXMs(ts, items, sdMath, stepSec, lastIdx, lg.etMs);
            const y1 = sdMath.clampCoord(ps.priceToCoordinate(lg.ep, fv), 16000);
            const x2 = resolveXMs(ts, items, sdMath, stepSec, lastIdx, lg.xtMs);
            const y2 = sdMath.clampCoord(ps.priceToCoordinate(lg.xp, fv), 16000);
            if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
            lastLeg = { x1, y1, x2, y2, lg };
            if (Math.max(x1, x2) < -30 || Math.min(x1, x2) > plotW + 30) continue;
            ctx.globalAlpha = 1;
            ctx.strokeStyle = lg.open ? (isShort ? '#ef4444' : '#10b981') : (lg.pnl >= 0 ? '#059669' : '#d97706');
            ctx.lineWidth = 2.2;
            if (lg.open) ctx.setLineDash([3, 2]);
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = isShort ? '#dc2626' : '#059669';
            ctx.beginPath();
            if (!isShort) { ctx.moveTo(x1, y1 - 5); ctx.lineTo(x1 - 5, y1 + 4); ctx.lineTo(x1 + 5, y1 + 4); }
            else { ctx.moveTo(x1, y1 + 5); ctx.lineTo(x1 - 5, y1 - 4); ctx.lineTo(x1 + 5, y1 - 4); }
            ctx.closePath(); ctx.fill();
            ctx.fillStyle = lg.open ? spanCol : (ch.outcome === 'SL' ? '#dc2626' : (lg.pnl >= 0 ? '#059669' : '#d97706'));
            ctx.beginPath(); ctx.arc(x2, y2, lg.open ? 4 : 3.5, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = isDark ? '#131722' : '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
            if (ch.legs.length > 1) {
                ctx.font = '700 8.5px ui-monospace,SFMono-Regular,Menlo,monospace';
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillStyle = spanCol; roundRect(ctx, x1 - 9, y1 + (isShort ? -19 : 7), 18, 12, 3); ctx.fill();
                ctx.fillStyle = '#fff'; ctx.fillText(`E${lg.n}`, x1, y1 + (isShort ? -12.5 : 13.5));
            }
        }
        // 5. Render all chain event points (`+`, `▲`, `▼`, `●`, `✕`) + selected point halo & callout
        const pts = Array.isArray(chainPoints) ? chainPoints : (typeof M.buildChainPoints === 'function' ? M.buildChainPoints(ch, curSym, 60) : []);
        const selIdx = Number.isFinite(Number(selectedPointIdx)) ? Number(selectedPointIdx) : -1;
        let selInfo = null;
        for (let pi = 0; pi < pts.length; pi++) {
            const pt = pts[pi];
            const px = resolveXMs(ts, items, sdMath, stepSec, lastIdx, pt.timeMs);
            const py = pt.price > 0 ? sdMath.clampCoord(ps.priceToCoordinate(pt.price, fv), 16000) : NaN;
            if (!Number.isFinite(px) || !Number.isFinite(py) || px < -10 || px > plotW + 10) continue;
            if (pt.kind === 'BE_SHIFT' || pt.kind === 'BE_SPLIT') {
                const isHit = pt.kind === 'BE_SHIFT';
                const hhmm = typeof M.formatShortTs === 'function' ? M.formatShortTs(pt.timeMs).split(' ').pop() : '';
                const bTxt = isHit ? `BE HIT ${hhmm}` : `BE→${Number(pt.price || 0).toFixed(0)} ${hhmm}`;
                ctx.save();
                ctx.globalAlpha = isHit ? 0.85 : 0.45;
                ctx.strokeStyle = isHit ? '#d97706' : '#f59e0b';
                ctx.lineWidth = isHit ? 1.25 : 1;
                ctx.setLineDash(isHit ? [3, 2] : [2, 4]);
                ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, topY + 20); ctx.lineTo(Math.round(px) + 0.5, railTop); ctx.stroke();
                ctx.setLineDash([]);
                ctx.font = `700 8px ui-monospace,SFMono-Regular,Menlo,monospace`;
                const bw = Math.ceil(ctx.measureText(bTxt).width) + 8;
                const bbx = Math.max(2, Math.min(plotW - bw - 2, px - bw * 0.5));
                const bby = isHit ? (topY + 20) : (topY + 37);
                ctx.globalAlpha = isHit ? 0.96 : 0.84;
                ctx.fillStyle = isHit ? '#d97706' : (isDark ? 'rgba(30,41,59,0.92)' : 'rgba(255,251,235,0.95)');
                roundRect(ctx, bbx, bby, bw, 13, 3); ctx.fill();
                if (!isHit) { ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 0.9; roundRect(ctx, bbx, bby, bw, 13, 3); ctx.stroke(); }
                ctx.fillStyle = isHit ? '#ffffff' : (isDark ? '#fbbf24' : '#92400e');
                ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
                ctx.fillText(bTxt, bbx + 4, bby + 6.8);
                ctx.restore();
            }
            const isSel = pt.idx === selIdx;
            drawPointGlyph(ctx, pt, px, py, { hot: true, selected: isSel, isDark });
            if (isSel) selInfo = { pt, px, py };
        }
        if (selInfo) drawPointCallout(ctx, selInfo.pt, selInfo.px, selInfo.py, plotW, railTop, isDark, fontBase);
        ctx.restore();
        return lastLeg;
    }

    function drawClusterFan(ctx, fanLayout, isDark, opts = {}) {
        if (!fanLayout || !Array.isArray(fanLayout.slots) || !fanLayout.slots.length) return;
        const dim = Boolean(opts.dim);
        const activePtKey = String(opts.activePtKey || '');
        ctx.save();
        ctx.globalAlpha = dim ? 0.16 : 0.98;
        ctx.fillStyle = isDark ? 'rgba(19,23,34,0.94)' : 'rgba(255,255,255,0.96)';
        roundRect(ctx, fanLayout.bx, fanLayout.by, fanLayout.bw, fanLayout.bh, fanLayout.bh * 0.5);
        ctx.fill();
        ctx.strokeStyle = isDark ? 'rgba(129,140,248,0.72)' : 'rgba(79,70,229,0.58)';
        ctx.lineWidth = activePtKey ? 1.5 : 1.1;
        roundRect(ctx, fanLayout.bx, fanLayout.by, fanLayout.bw, fanLayout.bh, fanLayout.bh * 0.5);
        ctx.stroke();
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.28)' : 'rgba(15,23,42,0.12)';
        ctx.lineWidth = 0.8;
        for (let i = 1; i < fanLayout.slots.length; i++) {
            const dx = (fanLayout.slots[i - 1].fx + fanLayout.slots[i].fx) * 0.5;
            ctx.beginPath(); ctx.moveTo(dx, fanLayout.by + 4); ctx.lineTo(dx, fanLayout.by + fanLayout.bh - 4); ctx.stroke();
        }
        for (let i = 0; i < fanLayout.slots.length; i++) {
            const sl = fanLayout.slots[i];
            const isSel = Boolean(activePtKey && `${sl.m.chKey}|${sl.m.pt.idx}` === activePtKey);
            drawPointGlyph(ctx, sl.m.pt, sl.fx, sl.fy, { hot: isSel, selected: isSel, isDark });
        }
        ctx.restore();
    }

    function drawClusterBadge(ctx, cluster, isDark, fontBase, opts = {}) {
        if (!cluster || !cluster.count) return;
        const x = cluster.px, y = cluster.py;
        const hot = Boolean(opts.hot);
        const dim = Boolean(opts.dim);
        const label = cluster.count > 99 ? '99+' : String(cluster.count);
        ctx.save();
        ctx.globalAlpha = dim ? 0.14 : (hot ? 1 : 0.94);
        const w = Math.max(21, label.length * 6 + 11);
        const h = 16;
        ctx.fillStyle = hot ? '#4338ca' : (isDark ? '#4f46e5' : '#3730a3');
        roundRect(ctx, x - w * 0.5, y - h * 0.5, w, h, h * 0.5); ctx.fill();
        ctx.strokeStyle = isDark ? '#0f172a' : '#ffffff'; ctx.lineWidth = hot ? 2 : 1.4;
        roundRect(ctx, x - w * 0.5, y - h * 0.5, w, h, h * 0.5); ctx.stroke();
        ctx.fillStyle = '#ffffff'; ctx.font = `800 8.5px ${fontBase}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(label, x, y + 0.4);
        ctx.restore();
    }

    const api = { drawSpotlight, drawPointGlyph, drawPointCallout, drawClusterFan, drawClusterBadge, resolvePillYs };
    if (root) root.TVChainSpotlightDraw = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
