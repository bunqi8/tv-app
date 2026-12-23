/**
 * Universal Zoom-Adaptive Trade Chain Overlay (`window.TVChainOverlay`)
 * ---------------------------------------------------------------------
 * Renders ANY strategy's `openChains` + `closedChains` cleanly on the main
 * chart pane via `TVStudyDrawRenderer.registerOverlay(...)`:
 *   - Strictly `O(log N + visible)` per frame (safe on 40K+ bars & 56K+ chains).
 *   - Bottom frosted swimlane rails (`C1`, `C2`, ...) show overlap without
 *     covering candles; 3-tier Zoom LOD (`far` | `normal` | `detail`).
 *   - Connected Entry -> Exit vectors color-coded by chain + single outcome chip.
 *   - Hover spotlight dims unrelated chains to ~16%, brightens hovered chain
 *     to 100%, draws dashed SL/TP guides + `E#` tags, and updates shared tooltip.
 *   - Zero localStorage writes except user toggling Overlay ON/OFF.
 */
(function (root) {
    'use strict';

    const OVERLAY_KEY = 'tv_chain_overlay';
    const LS_KEY = 'tv_strat_chain_overlay_v1';
    const PILL_ID = 'tv-chain-ov-pill';
    const MAX_LANES_DRAW = 5;

    let _enabled = true;
    let _wired = false;
    let _hoveredChainId = '';
    let _cachedSrcRef = null;
    let _cachedStrat = '';
    let _cachedIndex = null;
    let _cachedOpenAt = 0;

    function loadEnabled() {
        try {
            const raw = root.localStorage?.getItem?.(LS_KEY);
            if (raw === '0' || raw === 'false') return false;
        } catch (_) {}
        return true;
    }

    function setEnabled(next) {
        _enabled = Boolean(next);
        try {
            const v = _enabled ? '1' : '0';
            if (root.localStorage && root.localStorage.getItem(LS_KEY) !== v) {
                root.localStorage.setItem(LS_KEY, v);
            }
        } catch (_) {}
        if (!_enabled) _hoveredChainId = '';
        syncPill();
        try { if (typeof root.dispatchEvent === 'function' && typeof CustomEvent === 'function') root.dispatchEvent(new CustomEvent('tv_chain_overlay_toggled', { detail: { enabled: _enabled } })); } catch (_) {}
        requestRepaint();
        return _enabled;
    }

    function syncPill() {
        if (typeof document === 'undefined') return;
        const info = resolveActiveResult();
        const ch = getActiveChart();
        let show = Boolean(info);
        if (show && ch) {
            let cSym = '', cRes = '';
            try { cSym = normBaseSym(ch.symbol?.() || ''); cRes = normRes(ch.resolution?.() || ''); } catch (_) {}
            if (info.targetSym && cSym && info.targetSym !== cSym) show = false;
            if (info.targetRes && cRes && info.targetRes !== cRes) show = false;
        }
        let el = document.getElementById(PILL_ID);
        if (!show) { if (el) el.style.display = 'none'; return; }
        const host = document.getElementById('tv_chart_container') || document.body;
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = PILL_ID;
            el.style.cssText = 'position:absolute;right:82px;top:12px;z-index:30;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font:600 10.5px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;backdrop-filter:blur(6px);transition:all .15s;box-shadow:0 1px 4px rgba(15,23,42,.12);';
            el.onclick = (e) => { e.stopPropagation(); setEnabled(!_enabled); };
            if (typeof getComputedStyle === 'function' && host !== document.body && getComputedStyle(host).position === 'static') host.style.position = 'relative';
            host.appendChild(el);
        }
        const dark = Boolean(root.TVStudyDrawRenderer ? root.TVStrategyPanelUI?.isDark?.() : false);
        el.style.display = 'inline-flex';
        if (_enabled) {
            el.style.background = dark ? 'rgba(19,23,34,0.88)' : 'rgba(255,255,255,0.92)';
            el.style.border = dark ? '1px solid rgba(16,185,129,0.5)' : '1px solid rgba(5,150,105,0.45)';
            el.style.color = dark ? '#34d399' : '#047857';
            el.innerHTML = '<span style="width:6px;height:6px;border-radius:50%;background:#10b981;"></span><span>Chains</span>';
            el.title = 'Click to hide Trade Chain Overlay (keeps chart clean)';
        } else {
            el.style.background = dark ? 'rgba(19,23,34,0.72)' : 'rgba(248,250,252,0.88)';
            el.style.border = dark ? '1px solid rgba(148,163,184,0.3)' : '1px solid rgba(148,163,184,0.5)';
            el.style.color = dark ? '#94a3b8' : '#475569';
            el.innerHTML = '<span style="width:6px;height:6px;border-radius:50%;background:#94a3b8;"></span><span>Show Chains</span>';
            el.title = 'Click to show Trade Chain Overlay';
        }
    }

    function normBaseSym(s) { return String(s || '').trim().split(':').pop().toUpperCase(); }
    function normRes(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'M';
        return u;
    }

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

    function getActiveChart() {
        try { return root.tvWidget?.activeChart?.() || null; } catch (_) { return null; }
    }

    function requestRepaint() {
        const ch = getActiveChart();
        const r = root.TVStudyDrawRenderer;
        if (ch && r) {
            if (typeof r.ensureAttached === 'function') r.ensureAttached(ch);
            if (typeof r.requestRepaint === 'function') r.requestRepaint(ch);
        }
    }

    function resolveActiveResult() {
        const br = root.TVStrategyTesterBridge;
        const name = (br?.getActiveStrategyName?.() || root.StrategyEngine?.activeStrategyName || '').trim();
        if (!name) return null;
        const buf = br?.getBuffer?.(name) || null;
        const res = root.StrategyEngine?.resultsByStrategy?.get?.(name)
            || (root.StrategyTesterUI?.currentData?.strategyName === name ? root.StrategyTesterUI.currentData : null);
        if (!res) return null;
        const targetSym = normBaseSym(buf?.targetSym || res?.config?.symbol || '');
        const targetRes = normRes(buf?.targetRes || '');
        const curSym = br?.resolveDisplayCurrency?.(name) === 'INR' ? '₹' : '$';
        return { name, res, targetSym, targetRes, curSym };
    }

    function getIndex(info, lastBarMs) {
        const M = root.TVChainOverlayMath;
        if (!M || !info?.res) return null;
        const hasOpen = Boolean(info.res.openChains && info.res.openChains.length);
        const needOpenRefresh = hasOpen && Math.abs(lastBarMs - _cachedOpenAt) > 1000;
        if (_cachedSrcRef === info.res && _cachedStrat === info.name && _cachedIndex && !needOpenRefresh) {
            return _cachedIndex;
        }
        _cachedSrcRef = info.res;
        _cachedStrat = info.name;
        _cachedOpenAt = lastBarMs;
        _cachedIndex = M.buildChainIndex(info.res, { maxLanes: MAX_LANES_DRAW, nowMs: lastBarMs });
        return _cachedIndex;
    }

    function resolveXMs(ts, items, math, stepSec, lastIdx, ms) {
        const sec = ms >= 1e10 ? Math.floor(ms / 1000) : Math.floor(ms);
        const idx = math.binarySearchBarIndex(items, sec, { stepSec, interpolate: false });
        if (!Number.isFinite(idx)) return NaN;
        const clampedIdx = Math.max(-50, Math.min(lastIdx + 50, idx));
        return math.clampCoord(ts.indexToCoordinate(clampedIdx), 16000);
    }

    function computeVisibleWindow(axes, math, paneW) {
        const items = axes.items;
        const lastIdx = math.itemIndex(items[items.length - 1], items.length - 1);
        const firstItemIdx = math.itemIndex(items[0], 0);
        let visFromIdx = firstItemIdx;
        let visToIdx = lastIdx;
        try {
            const vr = axes.ts.visibleBarsStrictRange?.();
            if (vr && typeof vr.firstBar === 'function' && typeof vr.lastBar === 'function') {
                visFromIdx = Math.floor(vr.firstBar()) - 4;
                visToIdx = Math.ceil(vr.lastBar()) + 4;
            }
        } catch (_) {}
        const aFrom = Math.max(0, Math.min(items.length - 1, Math.floor(visFromIdx - firstItemIdx)));
        const aTo = Math.max(0, Math.min(items.length - 1, Math.ceil(visToIdx - firstItemIdx)));
        const visFromSec = math.itemTimeSec(items[aFrom]);
        const visToSec = math.itemTimeSec(items[aTo]);
        let pxPerBar = 6;
        if (lastIdx > firstItemIdx) {
            const xA = axes.ts.indexToCoordinate(lastIdx);
            const xB = axes.ts.indexToCoordinate(lastIdx - 1);
            if (Number.isFinite(xA) && Number.isFinite(xB) && Math.abs(xA - xB) > 0.05) pxPerBar = Math.abs(xA - xB);
            else pxPerBar = paneW / Math.max(1, visToIdx - visFromIdx);
        }
        return {
            visFromMs: visFromSec * 1000,
            visToMs: (visToSec + 60) * 1000,
            lastBarMs: math.itemTimeSec(items[items.length - 1]) * 1000,
            lastIdx,
            pxPerBar,
        };
    }

    function drawOverlay(ctx, axes, paneW, paneH, scratch, _visFromSec, pushHit, isDark, curSym, curRes) {
        if (!_enabled) return;
        const M = root.TVChainOverlayMath;
        const sdMath = root.TVStudyDrawMath;
        if (!M || !sdMath) return;
        const info = resolveActiveResult();
        if (!info) return;
        // Strict ticker & timeframe isolation: never paint XAUUSD chains on NIFTY or wrong TF!
        const cSym = normBaseSym(curSym);
        const cRes = normRes(curRes);
        if (info.targetSym && cSym && info.targetSym !== cSym) return;
        if (info.targetRes && cRes && info.targetRes !== cRes) return;

        const win = computeVisibleWindow(axes, sdMath, paneW);
        const index = getIndex(info, win.lastBarMs);
        if (!index || !index.count) return;

        const lod = M.pickLod(win.pxPerBar);
        const maxDraw = lod === 'far' ? 180 : 120;
        const q = M.queryVisibleChains(index, win.visFromMs, win.visToMs, maxDraw);
        if (!q.items.length) return;

        let maxLane = 0;
        for (let i = 0; i < q.items.length; i++) if (q.items[i].lane > maxLane) maxLane = q.items[i].lane;
        const lanesShown = Math.min(MAX_LANES_DRAW, maxLane + 1);
        const laneH = lod === 'far' ? 9 : 13;
        const laneGap = 3;
        const railH = lanesShown * (laneH + laneGap) + 7;
        const railTop = paneH - railH - 2;
        const ts = axes.ts, ps = axes.ps, fv = axes.firstVal, items = axes.items, stepSec = scratch.stepSec;
        const hotId = _hoveredChainId;

        ctx.save();
        // Bottom frosted swimlane strip (zero candle collision)
        ctx.fillStyle = isDark ? 'rgba(19,23,34,0.88)' : 'rgba(248,250,252,0.9)';
        ctx.fillRect(0, railTop, paneW, railH);
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(railTop) + 0.5);
        ctx.lineTo(paneW, Math.round(railTop) + 0.5);
        ctx.stroke();

        // Right-edge lane badges (`C1`, `C2`, ...)
        if (lod !== 'far') {
            ctx.font = '600 9px ui-monospace,SFMono-Regular,Menlo,monospace';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            for (let ln = 0; ln < lanesShown; ln++) {
                ctx.fillStyle = isDark ? 'rgba(148,163,184,0.8)' : 'rgba(71,85,105,0.8)';
                ctx.fillText(`C${ln + 1}`, paneW - 5, railTop + 4 + ln * (laneH + laneGap) + laneH * 0.5);
            }
        }

        const plotW = Math.max(20, paneW - 24);
        const fontBase = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';

        for (let i = 0; i < q.items.length; i++) {
            const ch = q.items[i];
            const chKey = ch.key || ch.id;
            const isHovered = Boolean(hotId && hotId === chKey);
            const dim = Boolean(hotId && !isHovered);
            const grp = `ov:${chKey}`;
            const sxRaw = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.startMs);
            const exRaw = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.endMs);
            if (!Number.isFinite(sxRaw) || !Number.isFinite(exRaw)) continue;
            const sx = Math.max(2, Math.min(plotW, sxRaw));
            const ex = Math.max(sx + 6, Math.min(plotW, exRaw));
            const ly = railTop + 4 + ch.lane * (laneH + laneGap);
            const tip = M.formatChainTooltip(ch, info.curSym);

            ctx.globalAlpha = dim ? 0.14 : (isHovered ? 0.98 : 0.84);
            ctx.fillStyle = ch.color;
            roundRect(ctx, sx, ly, Math.max(6, ex - sx), laneH, 3);
            ctx.fill();

            if (lod !== 'far') {
                // Leg ticks inside swimlane rail
                ctx.fillStyle = 'rgba(255,255,255,0.9)';
                for (let li = 0; li < ch.legs.length; li++) {
                    const lx = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.legs[li].etMs);
                    if (Number.isFinite(lx) && lx >= sx && lx <= ex) ctx.fillRect(lx - 1, ly + 2, 2, laneH - 4);
                }
                const rw = ex - sx;
                if (rw >= 52) {
                    ctx.font = `700 9px ui-monospace,SFMono-Regular,Menlo,monospace`;
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(M.formatChainChip(ch, info.curSym), sx + 5, ly + laneH * 0.5 + 0.5);
                }
            }
            pushHit(scratch, sx, ly - 1, ex, ly + laneH + 1, tip, grp);

            // Far LOD draws swimlane ribbons only (zero candle vectors / pills for instant 40K zoom-out!)
            if (lod === 'far') continue;

            // SL/TP dashed guide lines when hovered (or active open chain in detail mode)
            if ((isHovered || (lod === 'detail' && ch.isOpen)) && (ch.sl > 0 || ch.tp > 0)) {
                ctx.globalAlpha = isHovered ? 0.95 : 0.65;
                ctx.setLineDash([4, 3]);
                ctx.lineWidth = 1;
                if (ch.sl > 0) {
                    const sy = sdMath.clampCoord(ps.priceToCoordinate(ch.sl, fv), 16000);
                    if (Number.isFinite(sy) && sy >= 4 && sy < railTop) {
                        ctx.strokeStyle = '#dc2626';
                        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, sy); ctx.stroke();
                        ctx.font = `700 9px ${fontBase}`; ctx.fillStyle = '#dc2626'; ctx.textAlign = 'right';
                        ctx.fillText(`C${ch.lane + 1} SL ${ch.sl.toFixed(2)}`, ex, sy - 6);
                    }
                }
                if (ch.tp > 0) {
                    const ty = sdMath.clampCoord(ps.priceToCoordinate(ch.tp, fv), 16000);
                    if (Number.isFinite(ty) && ty >= 4 && ty < railTop) {
                        ctx.strokeStyle = '#059669';
                        ctx.beginPath(); ctx.moveTo(sx, ty); ctx.lineTo(ex, ty); ctx.stroke();
                        ctx.font = `700 9px ${fontBase}`; ctx.fillStyle = '#059669'; ctx.textAlign = 'right';
                        ctx.fillText(`C${ch.lane + 1} TP ${ch.tp.toFixed(2)}`, ex, ty - 6);
                    }
                }
                ctx.setLineDash([]);
            }

            // Connected Entry -> Exit vectors directly on candles
            ctx.globalAlpha = dim ? 0.12 : (isHovered ? 1 : 0.86);
            let lastLeg = null;
            for (let k = 0; k < ch.legs.length; k++) {
                const lg = ch.legs[k];
                const x1 = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, lg.etMs);
                const y1 = sdMath.clampCoord(ps.priceToCoordinate(lg.ep, fv), 16000);
                const x2 = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, lg.xtMs);
                const y2 = sdMath.clampCoord(ps.priceToCoordinate(lg.xp, fv), 16000);
                if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
                if (Math.max(x1, x2) < -10 || Math.min(x1, x2) > paneW + 10) continue;
                lastLeg = { x1, y1, x2, y2, lg };

                ctx.strokeStyle = lg.open ? ch.color : (lg.pnl >= 0 ? '#059669' : '#d97706');
                ctx.lineWidth = isHovered ? 2.2 : 1.4;
                if (lg.open) ctx.setLineDash([3, 2]);
                ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
                ctx.setLineDash([]);

                // Entry marker (triangle up for LONG, down for SHORT)
                ctx.fillStyle = ch.color;
                ctx.beginPath();
                if (ch.dir === 'LONG') {
                    ctx.moveTo(x1, y1 - 4); ctx.lineTo(x1 - 4, y1 + 3.5); ctx.lineTo(x1 + 4, y1 + 3.5);
                } else {
                    ctx.moveTo(x1, y1 + 4); ctx.lineTo(x1 - 4, y1 - 3.5); ctx.lineTo(x1 + 4, y1 - 3.5);
                }
                ctx.closePath(); ctx.fill();
                pushHit(scratch, x1 - 7, y1 - 7, x1 + 7, y1 + 7, tip, grp);

                // Exit dot
                ctx.fillStyle = lg.open ? ch.color : (ch.outcome === 'SL' ? '#dc2626' : (lg.pnl >= 0 ? '#059669' : '#d97706'));
                ctx.beginPath(); ctx.arc(x2, y2, lg.open ? 3.5 : 3, 0, Math.PI * 2); ctx.fill();
                if (!lg.open) {
                    ctx.strokeStyle = isDark ? '#131722' : '#ffffff';
                    ctx.lineWidth = 1; ctx.stroke();
                }
                pushHit(scratch, x2 - 7, y2 - 7, x2 + 7, y2 + 7, tip, grp);

                // Detail / hover compact leg tags
                if (isHovered || lod === 'detail') {
                    ctx.font = `700 9px ui-monospace,SFMono-Regular,Menlo,monospace`;
                    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                    const eTxt = `E${lg.n}`;
                    ctx.fillStyle = ch.color;
                    roundRect(ctx, x1 - 9, y1 + (ch.dir === 'LONG' ? 6 : -18), 18, 12, 3); ctx.fill();
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(eTxt, x1, y1 + (ch.dir === 'LONG' ? 12.5 : -11.5));
                }
            }

            // One compact end-of-chain outcome chip (never spamming every bar!)
            if (lastLeg && lastLeg.x2 > -20 && lastLeg.x2 < plotW + 10) {
                const chipTxt = M.formatChainChip(ch, info.curSym);
                ctx.font = `700 9px ui-monospace,SFMono-Regular,Menlo,monospace`;
                const cw = Math.ceil(ctx.measureText(chipTxt).width) + 8;
                const cx = Math.max(2, Math.min(plotW - cw, lastLeg.x2 - cw * 0.5));
                const cy = Math.max(4, Math.min(railTop - 16, lastLeg.y2 + (ch.lane % 2 === 0 ? 9 : -22)));
                ctx.fillStyle = ch.outcome === 'SL' ? '#dc2626' : (ch.outcome === 'TP' ? '#059669' : ch.color);
                roundRect(ctx, cx, cy, cw, 13, 3); ctx.fill();
                ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(chipTxt, cx + cw * 0.5, cy + 7);
                pushHit(scratch, cx, cy, cx + cw, cy + 13, tip, grp);
            }
        }
        ctx.restore();
    }

    function onHoverGroup(groupId) {
        const next = (groupId && String(groupId).startsWith('ov:')) ? String(groupId).slice(3) : '';
        if (next === _hoveredChainId) return;
        _hoveredChainId = next;
        requestRepaint();
    }

    function register() {
        const r = root.TVStudyDrawRenderer;
        if (!r || typeof r.registerOverlay !== 'function') return false;
        r.registerOverlay(OVERLAY_KEY, { draw: drawOverlay, onHoverGroup });
        const ch = getActiveChart();
        if (ch && typeof r.ensureAttached === 'function') r.ensureAttached(ch);
        return true;
    }

    function init() {
        if (_wired) { register(); syncPill(); requestRepaint(); return; }
        _wired = true;
        _enabled = loadEnabled();
        register();
        syncPill();
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('tv:studyDrawReady', () => { register(); syncPill(); requestRepaint(); });
            root.addEventListener('tv:chartReady', () => { register(); syncPill(); requestRepaint(); });
            root.addEventListener('strategy_performance_updated', () => { _cachedSrcRef = null; register(); syncPill(); requestRepaint(); });
            root.addEventListener('strategy_list_updated', () => { register(); syncPill(); });
            root.addEventListener('tv_strategy_chart_ctx_changed', () => { syncPill(); requestRepaint(); });
        }
    }

    const api = {
        OVERLAY_KEY,
        LS_KEY,
        PILL_ID,
        isEnabled: () => _enabled,
        setEnabled,
        toggle: () => setEnabled(!_enabled),
        syncPill,
        requestRepaint,
        init,
    };
    if (root) root.TVChainOverlay = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
