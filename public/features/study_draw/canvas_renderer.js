/**
 * Isolated TradingView pane-canvas renderer for TVStudyDraw.
 * Hooks pw._drawSources once per pane widget to draw:
 *   - 'bg' layer (linefills, filled boxes) BEFORE native candles/studies
 *   - 'fg' layer (lines, polylines, box borders/text, labels, tables) AFTER native candles
 * Zero per-frame allocations, live TradingView axes (linear/log/%/inverted/resize/DPR),
 * multi-pane safe, single delegated hover tooltip listener, instant orphan cleanup.
 */
(function (root) {
    'use strict';

    var math = root.TVStudyDrawMath;
    var _tooltipEl = null;
    var _rafPending = new WeakSet();
    var _overlays = new Map();

    function getBridge() { return root.TVChartBridge || null; }

    function getPaneWidgetsForChart(chart) {
        var b = getBridge();
        if (b && typeof b.getPaneWidgets === 'function') return b.getPaneWidgets(chart);
        try {
            var cw = chart && chart._chartWidget;
            if (!cw) return [];
            if (typeof cw.paneWidgets === 'function') return cw.paneWidgets() || [];
            if (Array.isArray(cw._paneWidgets)) return cw._paneWidgets;
            if (cw._paneWidgets && typeof cw._paneWidgets.value === 'function') return cw._paneWidgets.value() || [];
        } catch (_) {}
        return [];
    }

    function getModelFromChart(chart) {
        var b = getBridge();
        if (b && typeof b.getModel === 'function') return b.getModel(null, chart);
        try {
            var cw = chart && chart._chartWidget;
            var mw = cw && typeof cw.model === 'function' ? cw.model() : null;
            return mw && typeof mw.model === 'function' ? mw.model() : mw;
        } catch (_) { return null; }
    }

    function getPaneAxes(pw) {
        try {
            var st = typeof pw.state === 'function' ? pw.state() : pw._state;
            var mdl = st && typeof st.model === 'function' ? st.model() : null;
            var ms = mdl && typeof mdl.mainSeries === 'function' ? mdl.mainSeries() : null;
            var ts = mdl && typeof mdl.timeScale === 'function' ? mdl.timeScale() : null;
            var ps = (ms && typeof ms.priceScale === 'function' ? ms.priceScale() : null)
                || (st && typeof st.defaultPriceScale === 'function' ? st.defaultPriceScale() : null);
            var firstVal = ms && typeof ms.firstValue === 'function' ? ms.firstValue() : NaN;
            var bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
            var items = bars
                ? (typeof bars.items === 'function' ? bars.items() : (Array.isArray(bars._items) ? (Number.isFinite(bars._start) && Number.isFinite(bars._end) && (bars._start > 0 || bars._end < bars._items.length) ? bars._items.slice(bars._start, bars._end) : bars._items) : null))
                : null;
            if (!mdl || !ms || !ts || !ps || !items || !items.length) return null;
            if (typeof ts.indexToCoordinate !== 'function' || typeof ps.priceToCoordinate !== 'function') return null;
            if (!Number.isFinite(firstVal)) return null;
            return { mdl: mdl, ms: ms, ts: ts, ps: ps, firstVal: firstVal, items: items };
        } catch (_) { return null; }
    }

    function supportsCanvasDraw(chart) {
        try {
            var pws = getPaneWidgetsForChart(chart);
            if (!pws || !pws.length) return false;
            var pw = pws[0];
            if (!pw || typeof pw._drawSources !== 'function') return false;
            var mdl = getModelFromChart(chart);
            if (!mdl) return false;
            var ms = typeof mdl.mainSeries === 'function' ? mdl.mainSeries() : null;
            var ts = typeof mdl.timeScale === 'function' ? mdl.timeScale() : null;
            var ps = ms && typeof ms.priceScale === 'function' ? ms.priceScale() : null;
            return Boolean(ts && typeof ts.indexToCoordinate === 'function' && ps && typeof ps.priceToCoordinate === 'function');
        } catch (_) { return false; }
    }

    function getThemeIsDark() {
        try {
            if (root.document && root.document.body) {
                var b = root.document.body;
                if (b.classList.contains('theme-dark') || b.getAttribute('data-theme') === 'dark') return true;
            }
        } catch (_) {}
        return false;
    }

    function ensureTooltipEl() {
        if (_tooltipEl && _tooltipEl.isConnected) return _tooltipEl;
        if (typeof document === 'undefined' || !document.body) return null;
        var el = document.createElement('div');
        el.id = 'tv-sd-tooltip';
        el.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;display:none;max-width:300px;padding:6px 9px;border-radius:6px;font:11px/1.35 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;white-space:pre-line;box-shadow:0 4px 14px rgba(0,0,0,.28);border:1px solid rgba(128,128,128,.35);';
        document.body.appendChild(el);
        _tooltipEl = el;
        return el;
    }

    function bindTooltipListener(pw) {
        if (!pw) return;
        var targets = [];
        var c1 = typeof pw.canvas === 'function' ? pw.canvas() : pw._canvas;
        var c2 = pw._topCanvasBinding && pw._topCanvasBinding.canvasElement;
        if (c1 && typeof c1.addEventListener === 'function') targets.push(c1);
        if (c2 && c2 !== c1 && typeof c2.addEventListener === 'function') targets.push(c2);
        if (!targets.length) return;
        pw._tvSdTipBound = true;
        var downX = 0, downY = 0, downHit = false;
        var hitAt = function (e, refEl) {
            var sc = pw._tvSdScratch;
            if (!sc || !sc.hitCount) return null;
            var el = refEl || targets[0];
            var rect = el.getBoundingClientRect();
            var mx = e.clientX - rect.left, my = e.clientY - rect.top;
            for (var i = sc.hitCount - 1; i >= 0; i--) {
                var hb = sc.hits[i];
                if (mx >= hb.x1 && mx <= hb.x2 && my >= hb.y1 && my <= hb.y2) return hb;
            }
            return null;
        };
        var bindCanvas = function (cv) {
            if (!cv || cv._tvSdBound) return;
            cv._tvSdBound = true;
            var onMove = function (e) {
                var sc = pw._tvSdScratch;
                var hit = hitAt(e, cv);
                var nextGrp = hit && hit.groupId ? hit.groupId : '';
                if (sc && nextGrp !== (sc.activeGroup || '')) { sc.activeGroup = nextGrp; notifyHoverGroup(nextGrp); }
                if (cv.style) {
                    if (nextGrp) {
                        if (cv.style.cursor !== 'pointer') cv.style.cursor = 'pointer';
                        cv._tvSdCursorOwned = true;
                    } else if (cv._tvSdCursorOwned) {
                        cv._tvSdCursorOwned = false;
                        if (cv.style.cursor === 'pointer') cv.style.cursor = '';
                    }
                }
                if (!hit || !hit.tip) { if (_tooltipEl) _tooltipEl.style.display = 'none'; return; }
                var el = ensureTooltipEl();
                if (!el) return;
                var dark = getThemeIsDark();
                el.style.background = dark ? '#1e222d' : '#ffffff';
                el.style.color = dark ? '#d1d4dc' : '#131722';
                el.textContent = hit.tip;
                el.style.left = Math.min((root.innerWidth || 1200) - 220, Math.round(e.clientX + 12)) + 'px';
                el.style.top = Math.min((root.innerHeight || 800) - 80, Math.round(e.clientY + 12)) + 'px';
                el.style.display = 'block';
            };
            var onDown = function (e) {
                downX = e.clientX || 0; downY = e.clientY || 0;
                downHit = Boolean(pw._tvSdScratch && pw._tvSdScratch.hitCount);
            };
            var onUp = function (e) {
                if (!downHit) return;
                if (Math.hypot((e.clientX || 0) - downX, (e.clientY || 0) - downY) > 6) return;
                var hit = hitAt(e, cv);
                notifyClickGroup(hit && hit.groupId ? hit.groupId : '');
            };
            var onLeave = function () {
                var sc = pw._tvSdScratch;
                if (sc && sc.activeGroup) { sc.activeGroup = ''; notifyHoverGroup(''); }
                if (cv._tvSdCursorOwned && cv.style && cv.style.cursor === 'pointer') cv.style.cursor = '';
                cv._tvSdCursorOwned = false;
                if (_tooltipEl) _tooltipEl.style.display = 'none';
            };
            cv.addEventListener('mousemove', onMove, { passive: true });
            cv.addEventListener('pointerdown', onDown, { passive: true });
            cv.addEventListener('pointerup', onUp, { passive: true });
            cv.addEventListener('mouseleave', onLeave, { passive: true });
        };
        for (var ti = 0; ti < targets.length; ti++) bindCanvas(targets[ti]);
        var od = targets[0].ownerDocument;
        if (od && !od._tvSdEscBound && typeof od.addEventListener === 'function') {
            od._tvSdEscBound = true;
            od.addEventListener('keydown', function (e) {
                if (e.key === 'Escape') notifyClickGroup('__ESC__');
            });
        }
    }

    function notifyHoverGroup(groupId) {
        if (!_overlays.size) return;
        for (var ov of _overlays.values()) {
            if (ov && typeof ov.onHoverGroup === 'function') { try { ov.onHoverGroup(groupId); } catch (_) {} }
        }
    }

    function notifyClickGroup(groupId) {
        if (!_overlays.size) return;
        for (var ov of _overlays.values()) {
            if (groupId === '__ESC__' && ov && typeof ov.onEscape === 'function') { try { ov.onEscape(); } catch (_) {} }
            else if (ov && typeof ov.onClickGroup === 'function') { try { ov.onClickGroup(groupId); } catch (_) {} }
        }
    }

    function pushHit(scratch, x1, y1, x2, y2, tip, groupId) {
        if (!tip && !groupId) return;
        var idx = scratch.hitCount;
        var rec = scratch.hits[idx];
        if (!rec) { rec = { x1: 0, y1: 0, x2: 0, y2: 0, tip: '', groupId: '' }; scratch.hits[idx] = rec; }
        rec.x1 = x1; rec.y1 = y1; rec.x2 = x2; rec.y2 = y2; rec.tip = tip; rec.groupId = groupId || '';
        scratch.hitCount = idx + 1;
    }

    function resolveX(ts, items, stepSec, lastIdx, t, off, atLast, interp) {
        var idx;
        if (atLast) idx = lastIdx + (Number(off) || 0);
        else if (t) idx = math.binarySearchBarIndex(items, t, { stepSec: stepSec, interpolate: !!interp }) + (Number(off) || 0);
        else if (Number.isFinite(off)) idx = lastIdx + off;
        else return NaN;
        if (!Number.isFinite(idx)) return NaN;
        return math.clampCoord(ts.indexToCoordinate(idx), 16000);
    }

    function drawArrowHead(ctx, x, y, angle, size, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-size, -size * 0.45);
        ctx.lineTo(-size, size * 0.45);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
    }

    function drawSceneLayer(ctx, axes, sc, layer, paneW, paneH, scratch, visFromSec) {
        var ts = axes.ts, ps = axes.ps, fv = axes.firstVal, items = axes.items;
        var lastItem = items[items.length - 1];
        var lastIdx = math.itemIndex(lastItem, items.length - 1);
        var stepSec = scratch.stepSec;
        var fgDef = getThemeIsDark() ? '#d1d4dc' : '#131722';

        if (layer === 'bg') {
            // 1. Linefills (behind candles)
            var fills = sc.linefills;
            if (fills.length) {
                var fiStart = math.lowerBoundMaxTime(fills, visFromSec);
                for (var fi = fiStart; fi < fills.length; fi++) {
                    var fl = fills[fi];
                    var fx1 = resolveX(ts, items, stepSec, lastIdx, fl.t1, fl.off1, fl.atLast1, false);
                    var fx2 = resolveX(ts, items, stepSec, lastIdx, fl.t2, fl.off2, fl.atLast2, false);
                    if (!Number.isFinite(fx1) || !Number.isFinite(fx2)) continue;
                    if (fl.extend === 'left' || fl.extend === 'both') fx1 = Math.min(fx1, 0);
                    if (fl.extend === 'right' || fl.extend === 'both') fx2 = Math.max(fx2, paneW);
                    if (Math.max(fx1, fx2) < -20 || Math.min(fx1, fx2) > paneW + 20) continue;
                    var fy1a = math.clampCoord(ps.priceToCoordinate(fl.p1a, fv), 16000);
                    var fy1b = math.clampCoord(ps.priceToCoordinate(fl.p1b !== undefined ? fl.p1b : fl.p1a, fv), 16000);
                    var fy2a = math.clampCoord(ps.priceToCoordinate(fl.p2a, fv), 16000);
                    var fy2b = math.clampCoord(ps.priceToCoordinate(fl.p2b !== undefined ? fl.p2b : fl.p2a, fv), 16000);
                    if (!Number.isFinite(fy1a) || !Number.isFinite(fy1b) || !Number.isFinite(fy2a) || !Number.isFinite(fy2b)) continue;
                    ctx.fillStyle = fl.color || 'rgba(128,128,128,0.12)';
                    ctx.beginPath();
                    ctx.moveTo(fx1, fy1a);
                    ctx.lineTo(fx2, fy1b);
                    ctx.lineTo(fx2, fy2b);
                    ctx.lineTo(fx1, fy2a);
                    ctx.closePath();
                    ctx.fill();
                }
            }

            // 2. Filled boxes (behind candles)
            var boxesBg = sc.boxes;
            if (boxesBg.length) {
                var biStart = math.lowerBoundMaxTime(boxesBg, visFromSec);
                for (var bi = biStart; bi < boxesBg.length; bi++) {
                    var bx = boxesBg[bi];
                    if (!bx.bgColor && !bx.fill) continue;
                    var bx1 = resolveX(ts, items, stepSec, lastIdx, bx.t1, bx.off1, bx.atLast1, false);
                    var bx2 = resolveX(ts, items, stepSec, lastIdx, bx.t2, bx.off2, bx.atLast2, false);
                    if (!Number.isFinite(bx1) || !Number.isFinite(bx2)) continue;
                    if (bx.extend === 'left' || bx.extend === 'both') bx1 = Math.min(bx1, 0);
                    if (bx.extend === 'right' || bx.extend === 'both') bx2 = Math.max(bx2, paneW);
                    var by1 = math.clampCoord(ps.priceToCoordinate(bx.top, fv), 16000);
                    var by2 = math.clampCoord(ps.priceToCoordinate(bx.bottom, fv), 16000);
                    if (!Number.isFinite(by1) || !Number.isFinite(by2)) continue;
                    var rx = Math.min(bx1, bx2), rw = Math.abs(bx2 - bx1);
                    var ry = Math.min(by1, by2), rh = Math.abs(by2 - by1);
                    if (rx + rw < -4 || rx > paneW + 4 || ry + rh < -4 || ry > paneH + 4) continue;
                    ctx.fillStyle = bx.bgColor || bx.fill;
                    ctx.fillRect(rx, ry, Math.max(1, rw), Math.max(1, rh));
                }
            }
            return;
        }

        // 'fg' layer: Box borders & text, lines, polylines, labels, tables
        var boxesFg = sc.boxes;
        if (boxesFg.length) {
            var bfStart = math.lowerBoundMaxTime(boxesFg, visFromSec);
            for (var bf = bfStart; bf < boxesFg.length; bf++) {
                var box = boxesFg[bf];
                if (!box.borderColor && !box.text) continue;
                var fx = resolveX(ts, items, stepSec, lastIdx, box.t1, box.off1, box.atLast1, false);
                var fxE = resolveX(ts, items, stepSec, lastIdx, box.t2, box.off2, box.atLast2, false);
                if (!Number.isFinite(fx) || !Number.isFinite(fxE)) continue;
                if (box.extend === 'left' || box.extend === 'both') fx = Math.min(fx, 0);
                if (box.extend === 'right' || box.extend === 'both') fxE = Math.max(fxE, paneW);
                var fy1 = math.clampCoord(ps.priceToCoordinate(box.top, fv), 16000);
                var fy2 = math.clampCoord(ps.priceToCoordinate(box.bottom, fv), 16000);
                if (!Number.isFinite(fy1) || !Number.isFinite(fy2)) continue;
                var brx = Math.min(fx, fxE), brw = Math.max(1, Math.abs(fxE - fx));
                var bry = Math.min(fy1, fy2), brh = Math.max(1, Math.abs(fy2 - fy1));
                if (brx + brw < -4 || brx > paneW + 4 || bry + brh < -4 || bry > paneH + 4) continue;
                if (box.borderColor && box.borderWidth !== 0) {
                    ctx.strokeStyle = box.borderColor;
                    ctx.lineWidth = box.borderWidth || 1;
                    ctx.setLineDash(math.getLineDash(box.borderStyle));
                    ctx.strokeRect(brx + 0.5, bry + 0.5, Math.max(1, brw - 1), Math.max(1, brh - 1));
                    ctx.setLineDash([]);
                }
                if (box.text) {
                    var bfs = box.fontSize || 10;
                    ctx.font = (box.bold ? '600 ' : '') + bfs + 'px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';
                    ctx.fillStyle = box.textColor || fgDef;
                    ctx.textAlign = box.textHAlign || 'center';
                    ctx.textBaseline = box.textVAlign === 'top' ? 'top' : (box.textVAlign === 'bottom' ? 'bottom' : 'middle');
                    var tx = box.textHAlign === 'left' ? brx + 4 : (box.textHAlign === 'right' ? brx + brw - 4 : brx + brw / 2);
                    var ty = box.textVAlign === 'top' ? bry + 3 : (box.textVAlign === 'bottom' ? bry + brh - 3 : bry + brh / 2);
                    ctx.fillText(box.text, tx, ty);
                }
            }
        }

        // Polylines
        var polys = sc.polylines;
        for (var pi = 0; pi < polys.length; pi++) {
            var pl = polys[pi];
            var pts = pl.points;
            if (!pts || pts.length < 2) continue;
            ctx.beginPath();
            var started = false;
            for (var k = 0; k < pts.length; k++) {
                var p = pts[k];
                var px = resolveX(ts, items, stepSec, lastIdx, p.t !== undefined ? p.t : p.time, p.off, p.atLast, false);
                var py = math.clampCoord(ps.priceToCoordinate(p.price, fv), 16000);
                if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
                if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
            }
            if (!started) continue;
            if (pl.closed) ctx.closePath();
            if (pl.fillColor) { ctx.fillStyle = pl.fillColor; ctx.fill(); }
            if (pl.color !== 'transparent' && pl.width !== 0) {
                ctx.strokeStyle = pl.color || fgDef;
                ctx.lineWidth = pl.width || 1;
                ctx.setLineDash(math.getLineDash(pl.style));
                ctx.stroke();
                ctx.setLineDash([]);
            }
        }

        // Lines
        var lines = sc.lines;
        if (lines.length) {
            var liStart = math.lowerBoundMaxTime(lines, visFromSec);
            for (var li = liStart; li < lines.length; li++) {
                var ln = lines[li];
                var lx1 = resolveX(ts, items, stepSec, lastIdx, ln.t1, ln.off1, ln.atLast1, !!ln.interp);
                var lx2 = resolveX(ts, items, stepSec, lastIdx, ln.t2, ln.off2, ln.atLast2, !!ln.interp);
                var ly1 = math.clampCoord(ps.priceToCoordinate(ln.p1, fv), 16000);
                var ly2 = math.clampCoord(ps.priceToCoordinate(ln.p2, fv), 16000);
                if (!Number.isFinite(lx1) || !Number.isFinite(lx2) || !Number.isFinite(ly1) || !Number.isFinite(ly2)) continue;
                if (ln.extend && ln.extend !== 'none' && lx2 !== lx1) {
                    var slope = (ly2 - ly1) / (lx2 - lx1);
                    if (ln.extend === 'left' || ln.extend === 'both') {
                        var leftT = Math.min(lx1, lx2);
                        if (leftT > 0) { var nyL = Math.max(-16000, Math.min(16000, ly1 + slope * (0 - lx1))); if (lx1 <= lx2) { lx1 = 0; ly1 = nyL; } else { lx2 = 0; ly2 = nyL; } }
                    }
                    if (ln.extend === 'right' || ln.extend === 'both') {
                        var rightT = Math.max(lx1, lx2);
                        if (rightT < paneW) { var nyR = Math.max(-16000, Math.min(16000, ly1 + slope * (paneW - lx1))); if (lx2 >= lx1) { lx2 = paneW; ly2 = nyR; } else { lx1 = paneW; ly1 = nyR; } }
                    }
                }
                if (Math.max(lx1, lx2) < -6 || Math.min(lx1, lx2) > paneW + 6) continue;
                if (Math.max(ly1, ly2) < -6 || Math.min(ly1, ly2) > paneH + 6) continue;
                var lCol = ln.color || fgDef;
                ctx.strokeStyle = lCol;
                ctx.lineWidth = ln.width || 1;
                ctx.setLineDash(math.getLineDash(ln.style));
                ctx.beginPath();
                var snap = (ctx.lineWidth % 2 === 1 && Math.abs(ly1 - ly2) < 0.01) ? 0.5 : 0;
                ctx.moveTo(lx1, Math.round(ly1) + snap);
                ctx.lineTo(lx2, Math.round(ly2) + snap);
                ctx.stroke();
                ctx.setLineDash([]);
                if (ln.arrowRight) drawArrowHead(ctx, lx2, ly2, Math.atan2(ly2 - ly1, lx2 - lx1), ln.arrowSize || 7, lCol);
                if (ln.arrowLeft) drawArrowHead(ctx, lx1, ly1, Math.atan2(ly1 - ly2, lx1 - lx2), ln.arrowSize || 7, lCol);
            }
        }

        // Labels
        var labels = sc.labels;
        if (labels.length) {
            var lbStart = math.lowerBoundMaxTime(labels, visFromSec);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            for (var qi = lbStart; qi < labels.length; qi++) {
                var lb = labels[qi];
                var qx;
                if (lb.t2) {
                    var qa = resolveX(ts, items, stepSec, lastIdx, lb.t, lb.off, lb.atLast, false);
                    var qb = resolveX(ts, items, stepSec, lastIdx, lb.t2, lb.off2, lb.atLast2, false);
                    qx = (Number.isFinite(qa) && Number.isFinite(qb)) ? (qa + qb) * 0.5 : NaN;
                } else {
                    qx = resolveX(ts, items, stepSec, lastIdx, lb.t, lb.off, lb.atLast, !!lb.interp);
                }
                var qy = math.clampCoord(ps.priceToCoordinate(lb.price, fv), 16000);
                if (!Number.isFinite(qx) || !Number.isFinite(qy)) continue;
                if (qx < -120 || qx > paneW + 120 || qy < -80 || qy > paneH + 80) continue;
                var txt = lb.text !== undefined && lb.text !== null ? String(lb.text) : '';
                var fs = lb.size || 10;
                var dyPx = lb.dy || 0;
                var dxPx = lb.dx || 0;
                var style = lb.style || 'none';
                var tCol = lb.textColor || lb.color || fgDef;
                ctx.font = (lb.bold ? '700 ' : '500 ') + fs + 'px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';

                if (style === 'none' || (!lb.bgColor && !lb.borderColor)) {
                    var cx = qx + dxPx, cy = qy + dyPx;
                    ctx.textAlign = lb.align || 'center';
                    ctx.fillStyle = tCol;
                    if (txt.indexOf('\n') >= 0) {
                        var rows = txt.split('\n');
                        var lh = fs + 3;
                        var sy = cy - ((rows.length - 1) * lh) * 0.5;
                        for (var r = 0; r < rows.length; r++) ctx.fillText(rows[r], cx, sy + r * lh);
                    } else if (txt) {
                        ctx.fillText(txt, cx, cy);
                    }
                    if (lb.tooltip && txt) {
                        var mw = ctx.measureText(txt).width + 6;
                        pushHit(scratch, cx - mw / 2, cy - fs / 2 - 2, cx + mw / 2, cy + fs / 2 + 2, lb.tooltip);
                    }
                    continue;
                }

                var tRows = txt ? txt.split('\n') : [''];
                var lineH = fs + 3;
                var maxW = 0;
                for (var rr = 0; rr < tRows.length; rr++) {
                    var w = ctx.measureText(tRows[rr]).width;
                    if (w > maxW) maxW = w;
                }
                var padX = lb.padX !== undefined ? lb.padX : 5;
                var padY = lb.padY !== undefined ? lb.padY : 3;
                var bw = maxW + padX * 2, bh = tRows.length * lineH + padY * 2 - 2;
                var rxL = qx + dxPx - bw * 0.5;
                var ryT = qy + dyPx - bh * 0.5;
                if (style === 'label_up') ryT = qy + dyPx + 5;
                else if (style === 'label_down') ryT = qy + dyPx - bh - 5;
                else if (style === 'label_left') rxL = qx + dxPx + 5;
                else if (style === 'label_right') rxL = qx + dxPx - bw - 5;

                // O(1)-bounded zero-allocation collision stagger for stacked pill labels
                if (scratch.placed && scratch.placedCount < 256) {
                    var stepY = style === 'label_up' ? (bh + 3) : -(bh + 3);
                    for (var tryS = 0; tryS < 5; tryS++) {
                        var hitPill = false;
                        for (var pi = 0; pi < scratch.placedCount; pi++) {
                            var pb = scratch.placed[pi];
                            if (!(rxL + bw + 2 < pb.x1 || rxL > pb.x2 + 2 || ryT + bh + 2 < pb.y1 || ryT > pb.y2 + 2)) {
                                hitPill = true;
                                break;
                            }
                        }
                        if (!hitPill) break;
                        ryT += stepY;
                        if (ryT < 4) { ryT = 4; break; }
                        if (ryT + bh > paneH - 4) { ryT = Math.max(4, paneH - bh - 4); break; }
                    }
                    var pRec = scratch.placed[scratch.placedCount];
                    if (!pRec) { pRec = { x1: 0, y1: 0, x2: 0, y2: 0 }; scratch.placed[scratch.placedCount] = pRec; }
                    pRec.x1 = rxL; pRec.y1 = ryT; pRec.x2 = rxL + bw; pRec.y2 = ryT + bh;
                    scratch.placedCount++;
                }

                ctx.fillStyle = lb.bgColor || 'rgba(30,34,45,0.88)';
                ctx.beginPath();
                if (typeof ctx.roundRect === 'function') ctx.roundRect(rxL, ryT, bw, bh, 3);
                else ctx.rect(rxL, ryT, bw, bh);
                ctx.fill();
                if (lb.borderColor) {
                    ctx.strokeStyle = lb.borderColor;
                    ctx.lineWidth = lb.borderWidth || 1;
                    ctx.stroke();
                }
                ctx.textAlign = 'center';
                ctx.fillStyle = tCol;
                var startTextY = ryT + padY + fs * 0.5;
                for (var tr = 0; tr < tRows.length; tr++) ctx.fillText(tRows[tr], rxL + bw * 0.5, startTextY + tr * lineH);
                if (lb.tooltip) pushHit(scratch, rxL, ryT, rxL + bw, ryT + bh, lb.tooltip);
            }
        }

        // Corner Tables
        var tables = sc.tables;
        for (var ti = 0; ti < tables.length; ti++) {
            var tb = tables[ti];
            if (!tb || !Array.isArray(tb.rows) || !tb.rows.length) continue;
            var cols = 0;
            for (var rc = 0; rc < tb.rows.length; rc++) if (tb.rows[rc].length > cols) cols = tb.rows[rc].length;
            if (!cols) continue;
            var cellPadX = 6, cellPadY = 4, rowH = 18;
            var colW = [];
            ctx.font = '10px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';
            for (var c = 0; c < cols; c++) {
                var cwMax = 28;
                for (var r2 = 0; r2 < tb.rows.length; r2++) {
                    var cell = tb.rows[r2][c];
                    if (cell && cell.text) {
                        var cw = ctx.measureText(String(cell.text)).width + cellPadX * 2;
                        if (cw > cwMax) cwMax = cw;
                    }
                }
                colW.push(Math.min(220, Math.ceil(cwMax)));
            }
            var tw = 0; for (var cc = 0; cc < colW.length; cc++) tw += colW[cc];
            var th = tb.rows.length * rowH;
            var pos = tb.position || 'top_right';
            var tx0 = pos.indexOf('left') >= 0 ? 12 : (pos.indexOf('center') >= 0 ? (paneW - tw) / 2 : paneW - tw - 12);
            var ty0 = pos.indexOf('bottom') >= 0 ? paneH - th - 12 : (pos.indexOf('middle') >= 0 ? (paneH - th) / 2 : 42);
            if (tb.bgColor) { ctx.fillStyle = tb.bgColor; ctx.fillRect(tx0, ty0, tw, th); }
            for (var r3 = 0; r3 < tb.rows.length; r3++) {
                var cxOff = tx0;
                for (var c3 = 0; c3 < cols; c3++) {
                    var cd = tb.rows[r3][c3];
                    var w3 = colW[c3];
                    if (cd && cd.bgColor) { ctx.fillStyle = cd.bgColor; ctx.fillRect(cxOff, ty0 + r3 * rowH, w3, rowH); }
                    if (tb.borderColor) { ctx.strokeStyle = tb.borderColor; ctx.lineWidth = 1; ctx.strokeRect(cxOff + 0.5, ty0 + r3 * rowH + 0.5, w3, rowH); }
                    if (cd && cd.text) {
                        ctx.font = (cd.bold ? '700 ' : '400 ') + (cd.size || 10) + 'px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';
                        ctx.fillStyle = cd.color || fgDef;
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(String(cd.text), cxOff + w3 * 0.5, ty0 + r3 * rowH + rowH * 0.5 + 0.5);
                    }
                    cxOff += w3;
                }
            }
        }
    }

    function paintPaneLayer(pw, ctx, meta, chartWidget, store, layer, paneIdx) {
        if (!pw || !ctx || !chartWidget || (!store && !_overlays.size)) return;
        var map = store ? store.getSceneMap(chartWidget) : null;
        if ((!map || !map.size) && !_overlays.size) return;
        var axes = getPaneAxes(pw);
        if (!axes) return;

        var cv = ctx.canvas;
        var paneW = (cv && cv.clientWidth > 0) ? cv.clientWidth : ((meta && Number(meta.mediaSize && meta.mediaSize.width) > 0) ? meta.mediaSize.width : 1200);
        var paneH = (cv && cv.clientHeight > 0) ? cv.clientHeight : ((meta && Number(meta.mediaSize && meta.mediaSize.height) > 0) ? meta.mediaSize.height : 600);
        var scratch = pw._tvSdScratch || (pw._tvSdScratch = { hitCount: 0, hits: [], placedCount: 0, placed: [], stepSec: 60 });
        if (layer === 'fg') { scratch.hitCount = 0; scratch.placedCount = 0; if (!scratch.placed) scratch.placed = []; }

        // Visible time window for O(log N + visible) binary-search culling
        var items = axes.items;
        scratch.stepSec = math.computeMedianBarStepSec(items, 32);
        var visFromSec = 0;
        try {
            var vr = axes.ts.visibleBarsStrictRange && axes.ts.visibleBarsStrictRange();
            if (vr && typeof vr.firstBar === 'function') {
                var fIdx = vr.firstBar() - 25;
                var firstItemIdx = math.itemIndex(items[0], 0);
                var arrIdx = Math.max(0, Math.min(items.length - 1, Math.floor(fIdx - firstItemIdx)));
                visFromSec = math.itemTimeSec(items[arrIdx]);
            }
        } catch (_) {}

        var curSym = '';
        var curRes = '';
        try {
            var sInfo = axes.ms.symbolInfo && axes.ms.symbolInfo();
            curSym = math.normSymbol((sInfo && (sInfo.name || sInfo.ticker)) || (axes.ms.symbol && axes.ms.symbol()) || '');
            curRes = math.normResolution((axes.ms.interval && axes.ms.interval()) || '');
        } catch (_) {}

        // Clean orphan study scenes, deduplicate same studyId, and check live visibility on paint
        var studyMap = null;
        if (typeof axes.mdl.allStudies === 'function') {
            try {
                var sts = axes.mdl.allStudies();
                studyMap = scratch.studyMap || (scratch.studyMap = new Map());
                studyMap.clear();
                for (var s = 0; s < sts.length; s++) {
                    var sid = typeof sts[s].id === 'function' ? sts[s].id() : sts[s].id;
                    if (sid) studyMap.set(sid, sts[s]);
                }
            } catch (_) { studyMap = null; }
        }

        // Defense-in-depth: keep ONLY the newest scene per studyId (prevents stacked duplicate labels!)
        var latestByStudy = scratch.latestByStudy || (scratch.latestByStudy = new Map());
        latestByStudy.clear();
        if (map && map.size) {
            for (var sc0 of map.values()) {
                if (!sc0) continue;
                if (studyMap && sc0.studySeen && sc0.studyId && !studyMap.has(sc0.studyId)) {
                    map.delete(sc0.instanceId);
                    continue;
                }
                if (!sc0.studyId) continue;
                var prevSc = latestByStudy.get(sc0.studyId);
                if (!prevSc || (sc0.updatedAt || 0) >= (prevSc.updatedAt || 0)) {
                    if (prevSc && prevSc.instanceId !== sc0.instanceId) map.delete(prevSc.instanceId);
                    latestByStudy.set(sc0.studyId, sc0);
                } else {
                    map.delete(sc0.instanceId);
                }
            }
        }

        // Exact DPR scaling matching TradingView pane canvas idiom
        var m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
        var curScaleX = (m && Number.isFinite(m.a) && m.a > 0) ? m.a : 1;
        var ratio = (meta && Number(meta.pixelRatio) > 0)
            ? Number(meta.pixelRatio)
            : ((meta && Number(meta.horizontalPixelRatio) > 0)
                ? Number(meta.horizontalPixelRatio)
                : ((cv && cv.clientWidth > 0) ? (cv.width / cv.clientWidth) : (root.devicePixelRatio || 1)));
        var adjScale = curScaleX > 0 ? (ratio / curScaleX) : 1;

        ctx.save();
        if (Math.abs(adjScale - 1) > 0.02) ctx.scale(adjScale, adjScale);
        try {
            if (map && map.size) {
                for (var sc of map.values()) {
                    if (!sc) continue;
                    if (!sc.visible || sc.paneIndex !== paneIdx) continue;
                    if (studyMap && sc.studyId) {
                        var liveSrc = studyMap.get(sc.studyId);
                        if (liveSrc) {
                            try { if (typeof liveSrc.isSourceHidden === 'function' && liveSrc.isSourceHidden()) continue; } catch (_) {}
                            try { if (typeof liveSrc.isVisible === 'function' && !liveSrc.isVisible()) continue; } catch (_) {}
                        }
                    }
                    if (sc.symbol && curSym && sc.symbol !== curSym) continue;
                    if (sc.resolution && curRes && sc.resolution !== curRes) continue;
                    drawSceneLayer(ctx, axes, sc, layer, paneW, paneH, scratch, visFromSec);
                }
            }
            if (layer === 'fg' && paneIdx === 0 && _overlays.size) {
                var darkNow = getThemeIsDark();
                for (var ov of _overlays.values()) {
                    if (ov && typeof ov.draw === 'function') {
                        try { ov.draw(ctx, axes, paneW, paneH, scratch, visFromSec, pushHit, darkNow, curSym, curRes); } catch (_) {}
                    }
                }
            }
        } finally {
            ctx.restore();
        }
    }

    var _emptyStore = { getSceneMap: function () { return null; } };
    function ensureAttached(chart) { return attach(chart, _lastStore || _emptyStore); }
    var _lastStore = null;

    function registerOverlay(key, handler) {
        if (!key || !handler) return false;
        _overlays.set(String(key), handler);
        return true;
    }

    function unregisterOverlay(key) {
        return _overlays.delete(String(key));
    }

    function attach(chart, store) {
        if (store && store !== _emptyStore) _lastStore = store;
        if (!chart || (!store && !_emptyStore)) return false;
        var cw = chart._chartWidget;
        if (!cw) return false;
        var pws = getPaneWidgetsForChart(chart);
        if (!pws || !pws.length) return false;
        var ok = false;
        for (var i = 0; i < pws.length; i++) {
            var pw = pws[i];
            if (!pw || typeof pw._drawSources !== 'function') continue;
            if (!pw._tvStudyDrawPatched) {
                pw._tvStudyDrawPatched = true;
                var orig = pw._drawSources;
                (function (paneWgt, origFn, fallbackIdx) {
                    paneWgt._drawSources = function (ctx, meta) {
                        var isMain = typeof this.containsMainSeries === 'function' ? this.containsMainSeries() : (fallbackIdx === 0);
                        var pIdx = isMain ? 0 : fallbackIdx;
                        try { paintPaneLayer(this, ctx, meta, cw, _lastStore || _emptyStore, 'bg', pIdx); } catch (_) {}
                        var ret = origFn.apply(this, arguments);
                        try { paintPaneLayer(this, ctx, meta, cw, _lastStore || _emptyStore, 'fg', pIdx); } catch (_) {}
                        return ret;
                    };
                })(pw, orig, i);
                bindTooltipListener(pw);
            }
            ok = true;
        }
        return ok;
    }

    function requestRepaint(chart) {
        if (!chart) return;
        var cw = chart._chartWidget;
        if (!cw || _rafPending.has(cw)) return;
        _rafPending.add(cw);
        var run = function () {
            _rafPending.delete(cw);
            try {
                var mdl = getModelFromChart(chart);
                if (mdl && typeof mdl.lightUpdate === 'function') mdl.lightUpdate();
            } catch (_) {}
        };
        if (typeof root.requestAnimationFrame === 'function') root.requestAnimationFrame(run);
        else setTimeout(run, 16);
    }

    root.TVStudyDrawRenderer = {
        supportsCanvasDraw: supportsCanvasDraw,
        attach: attach,
        ensureAttached: ensureAttached,
        registerOverlay: registerOverlay,
        unregisterOverlay: unregisterOverlay,
        requestRepaint: requestRepaint,
        paintPaneLayer: paintPaneLayer
    };
})(typeof window !== 'undefined' ? window : globalThis);
