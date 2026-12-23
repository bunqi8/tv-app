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
    let _hoveredChainKey = '';
    let _pinnedChainKey = '';
    let _xhairMatches = [];
    let _xhairMs = 0;
    let _xhairChart = null;
    let _xhairRaf = 0;
    let _cachedSrcRef = null;
    let _cachedStrat = '';
    let _cachedIndex = null;
    let _cachedOpenAt = 0;
    let _savedPs = null;   // { psApi, autoScale, from, to, key }
    let _psAnimRaf = 0;
    let _psFittedKey = '';

    function getPsApi() {
        try {
            const b = root.TVChartBridge?.getMainPriceScaleApi?.();
            if (b && b.psApi) return b.psApi;
            const ch = getActiveChart();
            const p = ch?.getPanes?.()?.[0];
            const ps = p?.getMainSourcePriceScale?.() || p?.getRightPriceScales?.()?.[0] || null;
            if (!ps || typeof ps.getVisiblePriceRange !== 'function' || typeof ps.setVisiblePriceRange !== 'function') return null;
            if (typeof ps.isLocked === 'function' && ps.isLocked()) return null;
            return ps;
        } catch (_) { return null; }
    }

    function animatePriceRange(psApi, targetFrom, targetTo, onDone) {
        if (_psAnimRaf) {
            try { (root.cancelAnimationFrame || clearTimeout)(_psAnimRaf); } catch (_) {}
            _psAnimRaf = 0;
        }
        const cur = psApi.getVisiblePriceRange?.();
        if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) {
            try { psApi.setVisiblePriceRange({ from: targetFrom, to: targetTo }); } catch (_) {}
            if (onDone) onDone();
            return;
        }
        const f0 = cur.from, t0 = cur.to;
        if (Math.abs(targetFrom - f0) < 1e-6 && Math.abs(targetTo - t0) < 1e-6) { if (onDone) onDone(); return; }
        const dur = 180;
        const start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const raf = typeof root.requestAnimationFrame === 'function' ? root.requestAnimationFrame : (fn) => setTimeout(fn, 16);
        const step = () => {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const p = Math.min(1, (now - start) / dur);
            const ease = 1 - Math.pow(1 - p, 3);
            try {
                psApi.setVisiblePriceRange({ from: f0 + (targetFrom - f0) * ease, to: t0 + (targetTo - t0) * ease });
            } catch (_) { _psAnimRaf = 0; if (onDone) onDone(); return; }
            if (p < 1) _psAnimRaf = raf(step);
            else { _psAnimRaf = 0; if (onDone) onDone(); }
        };
        _psAnimRaf = raf(step);
    }

    function fitPriceScaleForChain(ch) {
        if (!ch || !(ch.sl > 0 || ch.tp > 0 || ch.beTrigger > 0)) return;
        const ck = ch.key || ch.id;
        if (_psFittedKey === ck) return;
        const psApi = getPsApi();
        if (!psApi) return;
        const cur = psApi.getVisiblePriceRange?.();
        if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) return;
        const base = _savedPs && _savedPs.psApi === psApi ? _savedPs : {
            psApi,
            autoScale: typeof psApi.isAutoScale === 'function' ? Boolean(psApi.isAutoScale()) : true,
            from: cur.from,
            to: cur.to,
        };
        const prices = [base.from, base.to];
        if (ch.sl > 0) prices.push(ch.sl);
        if (ch.tp > 0) prices.push(ch.tp);
        if (ch.origTp > 0) prices.push(ch.origTp);
        if (ch.beTrigger > 0) prices.push(ch.beTrigger);
        if (Array.isArray(ch.legs)) for (let i = 0; i < ch.legs.length; i++) {
            if (ch.legs[i].ep > 0) prices.push(ch.legs[i].ep);
            if (ch.legs[i].xp > 0) prices.push(ch.legs[i].xp);
        }
        const rawLo = Math.min(...prices), rawHi = Math.max(...prices);
        const span = Math.max(1e-6, rawHi - rawLo);
        const pad = span * 0.08;
        const wantLo = rawLo < base.from ? (rawLo - pad) : base.from;
        const wantHi = rawHi > base.to ? (rawHi + pad) : base.to;
        if (wantLo >= base.from && wantHi <= base.to) { _psFittedKey = ck; return; }
        _savedPs = base;
        _psFittedKey = ck;
        try { if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(false); } catch (_) {}
        animatePriceRange(psApi, wantLo, wantHi);
    }

    function restorePriceScale() {
        _psFittedKey = '';
        if (!_savedPs) return;
        const saved = _savedPs;
        _savedPs = null;
        animatePriceRange(saved.psApi, saved.from, saved.to, () => {
            if (saved.autoScale && typeof saved.psApi.setAutoScale === 'function') {
                try { saved.psApi.setAutoScale(true); } catch (_) {}
            }
        });
    }

    function syncPriceScaleFocus() {
        const key = _pinnedChainKey || _hoveredChainKey;
        if (!key || !_enabled || !_cachedIndex) { restorePriceScale(); return; }
        const ch = _cachedIndex.items.find((x) => (x.key || x.id) === key);
        if (ch) fitPriceScaleForChain(ch);
    }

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
        if (!_enabled) {
            _hoveredChainKey = '';
            _pinnedChainKey = '';
            _xhairMatches = [];
            restorePriceScale();
            root.TVChainInspectorCard?.hideAll?.();
        }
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
        if (!show) { if (el) el.style.display = 'none'; root.TVChainInspectorCard?.hideAll?.(); return; }
        const host = root.TVChainInspectorCard?.ensureHud?.() || document.getElementById('tv_chart_container') || document.body;
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = PILL_ID;
            el.style.cssText = 'display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font:600 10.5px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;backdrop-filter:blur(6px);transition:all .15s;box-shadow:0 1px 4px rgba(15,23,42,.12);white-space:nowrap;';
            el.onclick = (e) => { e.stopPropagation(); setEnabled(!_enabled); };
            host.appendChild(el);
        } else if (host.id === 'tv-chain-hud' && el.parentNode !== host) {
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
        const laneH = lod === 'far' ? 6 : 9;
        const laneGap = 3;
        const railH = lanesShown * (laneH + laneGap) + 7;
        const railTop = paneH - railH - 2;
        const ts = axes.ts, ps = axes.ps, fv = axes.firstVal, items = axes.items, stepSec = scratch.stepSec;
        const activeKey = _pinnedChainKey || _hoveredChainKey;
        const hasCard = Boolean(root.TVChainInspectorCard);
        let activeChainObj = null;

        ctx.save();
        // Bottom frosted swimlane strip (slim non-intrusive lanes)
        ctx.fillStyle = isDark ? 'rgba(19,23,34,0.88)' : 'rgba(248,250,252,0.92)';
        ctx.fillRect(0, railTop, paneW, railH);
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(railTop) + 0.5);
        ctx.lineTo(paneW, Math.round(railTop) + 0.5);
        ctx.stroke();

        // Right-edge lane badges (`C1`, `C2`, ...)
        if (lod !== 'far') {
            ctx.font = '600 8.5px ui-monospace,SFMono-Regular,Menlo,monospace';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            for (let ln = 0; ln < lanesShown; ln++) {
                ctx.fillStyle = isDark ? 'rgba(148,163,184,0.82)' : 'rgba(71,85,105,0.82)';
                ctx.fillText(`C${ln + 1}`, paneW - 5, railTop + 4 + ln * (laneH + laneGap) + laneH * 0.5);
            }
        }

        const plotW = Math.max(20, paneW - 24);
        const fontBase = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif';

        for (let i = 0; i < q.items.length; i++) {
            const ch = q.items[i];
            const chKey = ch.key || ch.id;
            const isHot = Boolean(activeKey && activeKey === chKey);
            if (isHot) activeChainObj = ch;
            const dim = Boolean(activeKey && !isHot);
            const grp = `ov:${chKey}`;
            const sxRaw = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.startMs);
            const exRaw = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.endMs);
            if (!Number.isFinite(sxRaw) || !Number.isFinite(exRaw)) continue;
            const startClipped = sxRaw < 2;
            const endClipped = exRaw > plotW;
            const sx = Math.max(2, Math.min(plotW, sxRaw));
            const ex = Math.max(sx + 6, Math.min(plotW, exRaw));
            const ly = railTop + 4 + ch.lane * (laneH + laneGap);
            const tip = hasCard ? '' : M.formatChainTooltip(ch, info.curSym);

            ctx.globalAlpha = dim ? 0.1 : (isHot ? 1 : 0.78);
            ctx.fillStyle = ch.color;
            roundRect(ctx, sx, ly, Math.max(6, ex - sx), laneH, 2.5);
            ctx.fill();

            // Crisp Start / End caps (shows whether real chain boundary is visible vs clipped off-screen!)
            ctx.globalAlpha = dim ? 0.12 : 0.96;
            if (!startClipped) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(sx, ly, 2, laneH);
            }
            if (!endClipped) {
                if (ch.isOpen) {
                    ctx.fillStyle = '#ffffff';
                    ctx.beginPath(); ctx.moveTo(ex - 4, ly + 1.5); ctx.lineTo(ex - 1, ly + laneH * 0.5); ctx.lineTo(ex - 4, ly + laneH - 1.5); ctx.closePath(); ctx.fill();
                } else {
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(ex - 2, ly, 2, laneH);
                }
            }

            // Sticky visible label pinned inside visible portion of long-running chains
            if (lod !== 'far') {
                ctx.globalAlpha = dim ? 0.12 : 0.98;
                ctx.fillStyle = 'rgba(255,255,255,0.82)';
                for (let li = 0; li < ch.legs.length; li++) {
                    const lx = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, ch.legs[li].etMs);
                    if (Number.isFinite(lx) && lx > sx + 2 && lx < ex - 2) ctx.fillRect(lx - 0.75, ly + 1.5, 1.5, laneH - 3);
                }
                const rw = ex - sx;
                if (rw >= 58) {
                    ctx.font = '700 8px ui-monospace,SFMono-Regular,Menlo,monospace';
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillStyle = '#ffffff';
                    const lbl = M.formatChainChip(ch, info.curSym, { withId: rw >= 160 });
                    ctx.fillText(lbl, sx + (startClipped ? 6 : 5), ly + laneH * 0.5 + 0.3, Math.max(0, rw - 12));
                }
            }
            pushHit(scratch, sx, ly - 2, ex, ly + laneH + 2, tip, grp);

            // Vertical START / END bookend hairlines + subtle span band for the hovered/pinned chain
            if (isHot) {
                ctx.save();
                ctx.globalAlpha = isDark ? 0.08 : 0.055;
                ctx.fillStyle = ch.color;
                ctx.fillRect(sx, 0, Math.max(2, ex - sx), railTop);
                ctx.globalAlpha = 0.85;
                ctx.setLineDash([4, 3]);
                ctx.lineWidth = 1.25;
                ctx.strokeStyle = ch.color;
                if (!startClipped) {
                    ctx.beginPath(); ctx.moveTo(sx + 0.5, 0); ctx.lineTo(sx + 0.5, railTop); ctx.stroke();
                    const sTxt = `START ${M.formatShortTs(ch.startMs)}`;
                    ctx.font = `700 8.5px ${fontBase}`;
                    const sw = Math.ceil(ctx.measureText(sTxt).width) + 8;
                    const sbx = Math.max(2, Math.min(plotW - sw, sx + 2));
                    ctx.fillStyle = ch.color; roundRect(ctx, sbx, 6, sw, 14, 3); ctx.fill();
                    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
                    ctx.fillText(sTxt, sbx + 4, 13.5);
                }
                if (!endClipped) {
                    ctx.beginPath(); ctx.moveTo(ex - 0.5, 0); ctx.lineTo(ex - 0.5, railTop); ctx.stroke();
                    const eTxt = ch.isOpen ? (ch.outcome === 'WAIT' ? 'WAIT' : 'LIVE') : `END ${M.formatShortTs(ch.endMs)}`;
                    ctx.font = `700 8.5px ${fontBase}`;
                    const ew = Math.ceil(ctx.measureText(eTxt).width) + 8;
                    const ebx = Math.max(2, Math.min(plotW - ew, ex - ew - 2));
                    ctx.fillStyle = ch.outcome === 'SL' ? '#dc2626' : ch.color; roundRect(ctx, ebx, 6, ew, 14, 3); ctx.fill();
                    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
                    ctx.fillText(eTxt, ebx + 4, 13.5);
                }
                ctx.setLineDash([]);
                ctx.restore();
            }

            // SL / TP / BE-Trigger dashed guide lines STRICTLY for the hovered or pinned chain
            if (isHot && (ch.sl > 0 || ch.tp > 0 || ch.beTrigger > 0)) {
                ctx.globalAlpha = 0.96;
                ctx.setLineDash([4, 3]);
                ctx.lineWidth = 1.1;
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
                        ctx.strokeStyle = ch.beMoved ? '#d97706' : '#059669';
                        ctx.beginPath(); ctx.moveTo(sx, ty); ctx.lineTo(ex, ty); ctx.stroke();
                        ctx.font = `700 9px ${fontBase}`; ctx.fillStyle = ch.beMoved ? '#d97706' : '#059669'; ctx.textAlign = 'right';
                        ctx.fillText(`C${ch.lane + 1} ${ch.beMoved ? 'TP→BE' : 'TP'} ${ch.tp.toFixed(2)}`, ex, ty - 6);
                    }
                }
                if (ch.beTrigger > 0) {
                    const by = sdMath.clampCoord(ps.priceToCoordinate(ch.beTrigger, fv), 16000);
                    if (Number.isFinite(by) && by >= 4 && by < railTop) {
                        ctx.setLineDash([2, 3]);
                        ctx.strokeStyle = '#d97706';
                        ctx.beginPath(); ctx.moveTo(sx, by); ctx.lineTo(ex, by); ctx.stroke();
                        ctx.font = `700 8.5px ${fontBase}`; ctx.fillStyle = '#b45309'; ctx.textAlign = 'left';
                        ctx.fillText(ch.beMoved ? `✓ BE Hit ${ch.beTrigger.toFixed(2)}` : `BE Trig ${ch.beTrigger.toFixed(2)} → TP to Entry`, sx + 4, by - 5);
                    }
                }
                ctx.setLineDash([]);
            }

            // Candle vectors & pills draw ONLY when hovered or pinned; idle registers invisible
            // hitboxes over entry/exit/`+` marker offsets so hovering/clicking candles always works!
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

                // Generous hitboxes covering native TV BelowBar/AboveBar `+`, `▲`, `▼`, `●`, `×` shapes
                if (lod !== 'far' || isHot) {
                    pushHit(scratch, x1 - 10, y1 - 18, x1 + 10, y1 + 18, tip, grp);
                    pushHit(scratch, x2 - 10, y2 - 18, x2 + 10, y2 + 18, tip, grp);
                }
                if (!isHot) continue;

                ctx.globalAlpha = 1;
                ctx.strokeStyle = lg.open ? ch.color : (lg.pnl >= 0 ? '#059669' : '#d97706');
                ctx.lineWidth = 2.4;
                if (lg.open) ctx.setLineDash([3, 2]);
                ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
                ctx.setLineDash([]);

                const segDist = Math.hypot(x2 - x1, y2 - y1);
                if (segDist > 18) {
                    const steps = Math.min(5, Math.floor(segDist / 28));
                    for (let sp = 1; sp <= steps; sp++) {
                        const fr = sp / (steps + 1);
                        const hx = x1 + (x2 - x1) * fr, hy = y1 + (y2 - y1) * fr;
                        pushHit(scratch, hx - 7, hy - 7, hx + 7, hy + 7, tip, grp);
                    }
                }

                // Entry marker
                ctx.fillStyle = ch.color;
                ctx.beginPath();
                if (ch.dir === 'LONG') {
                    ctx.moveTo(x1, y1 - 4.5); ctx.lineTo(x1 - 4.5, y1 + 4); ctx.lineTo(x1 + 4.5, y1 + 4);
                } else {
                    ctx.moveTo(x1, y1 + 4.5); ctx.lineTo(x1 - 4.5, y1 - 4); ctx.lineTo(x1 + 4.5, y1 - 4);
                }
                ctx.closePath(); ctx.fill();

                // Exit dot
                ctx.fillStyle = lg.open ? ch.color : (ch.outcome === 'SL' ? '#dc2626' : (lg.pnl >= 0 ? '#059669' : '#d97706'));
                ctx.beginPath(); ctx.arc(x2, y2, lg.open ? 4 : 3.5, 0, Math.PI * 2); ctx.fill();
                if (!lg.open) {
                    ctx.strokeStyle = isDark ? '#131722' : '#ffffff';
                    ctx.lineWidth = 1.2; ctx.stroke();
                }

                // Compact leg tag (`E1`, `E2`, ...)
                ctx.font = '700 9px ui-monospace,SFMono-Regular,Menlo,monospace';
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillStyle = ch.color;
                roundRect(ctx, x1 - 9, y1 + (ch.dir === 'LONG' ? 6 : -18), 18, 12, 3); ctx.fill();
                ctx.fillStyle = '#ffffff';
                ctx.fillText(`E${lg.n}`, x1, y1 + (ch.dir === 'LONG' ? 12.5 : -11.5));
            }

            // Outcome chip drawn ONLY for the active hovered/pinned chain
            if (isHot && lastLeg && lastLeg.x2 > -20 && lastLeg.x2 < plotW + 10) {
                const chipTxt = M.formatChainChip(ch, info.curSym);
                ctx.font = '700 9px ui-monospace,SFMono-Regular,Menlo,monospace';
                const cw = Math.ceil(ctx.measureText(chipTxt).width) + 8;
                const cx = Math.max(2, Math.min(plotW - cw, lastLeg.x2 - cw * 0.5));
                const cy = Math.max(22, Math.min(railTop - 16, lastLeg.y2 + (ch.lane % 2 === 0 ? 9 : -22)));
                ctx.fillStyle = ch.outcome === 'SL' ? '#dc2626' : (ch.outcome === 'TP' ? '#059669' : ch.color);
                roundRect(ctx, cx, cy, cw, 13, 3); ctx.fill();
                ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(chipTxt, cx + cw * 0.5, cy + 7);
                pushHit(scratch, cx, cy, cx + cw, cy + 13, tip, grp);
            }
        }
        ctx.restore();

        if (hasCard) {
            const cardObj = activeChainObj || (activeKey ? index.items.find((x) => (x.key || x.id) === activeKey) : null);
            const ci = cardObj && _xhairMatches.length ? _xhairMatches.findIndex((x) => (x.key || x.id) === (cardObj.key || cardObj.id)) : -1;
            root.TVChainInspectorCard.renderCard(cardObj ? M.buildChainCardModel(cardObj, info.curSym) : null, {
                pinned: Boolean(_pinnedChainKey && cardObj),
                isDark,
                cycleIndex: ci >= 0 ? ci : 0,
                cycleCount: ci >= 0 ? _xhairMatches.length : 0,
            });
        }
    }

    function onHoverGroup(groupId) {
        const next = (groupId && String(groupId).startsWith('ov:')) ? String(groupId).slice(3) : '';
        if (next === _hoveredChainKey) return;
        _hoveredChainKey = next;
        syncPriceScaleFocus();
        requestRepaint();
    }

    function onClickGroup(groupId) {
        if (!_enabled) return;
        const next = (groupId && String(groupId).startsWith('ov:')) ? String(groupId).slice(3) : '';
        if (next) {
            _pinnedChainKey = _pinnedChainKey === next ? '' : next;
            syncPriceScaleFocus();
            requestRepaint();
        } else if (_pinnedChainKey) {
            _pinnedChainKey = '';
            syncPriceScaleFocus();
            requestRepaint();
        }
    }

    function onEscape() {
        if (!_pinnedChainKey) return;
        _pinnedChainKey = '';
        syncPriceScaleFocus();
        requestRepaint();
    }

    function stepPinned(delta) {
        if (!_xhairMatches.length) return;
        const curIdx = _xhairMatches.findIndex((x) => (x.key || x.id) === _pinnedChainKey);
        const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + _xhairMatches.length) % _xhairMatches.length;
        _pinnedChainKey = _xhairMatches[nextIdx].key || _xhairMatches[nextIdx].id;
        syncPriceScaleFocus();
        requestRepaint();
    }

    function bindCrosshair() {
        const ch = getActiveChart();
        if (!ch || ch === _xhairChart || typeof ch.crossHairMoved !== 'function') return;
        _xhairChart = ch;
        try {
            ch.crossHairMoved().subscribe(null, (param) => {
                if (!_enabled) return;
                const rawT = Number(param && param.time || 0);
                if (!(rawT > 0)) return;
                _xhairMs = rawT < 1e11 ? rawT * 1000 : rawT;
                if (_xhairRaf) return;
                const raf = typeof root.requestAnimationFrame === 'function' ? root.requestAnimationFrame : (fn) => setTimeout(fn, 16);
                _xhairRaf = raf(() => {
                    _xhairRaf = 0;
                    const info = resolveActiveResult();
                    const M = root.TVChainOverlayMath;
                    if (!info || !M || !_cachedIndex) { root.TVChainInspectorCard?.renderXhairChip?.(0, '', false); return; }
                    const hits = M.findChainsAtTime(_cachedIndex, _xhairMs, 12);
                    _xhairMatches = hits;
                    const dark = Boolean(root.TVStrategyPanelUI?.isDark?.());
                    const hhmm = hits.length ? M.formatShortTs(_xhairMs).split(' ').pop() : '';
                    root.TVChainInspectorCard?.renderXhairChip?.(hits.length, hhmm, dark);
                });
            });
        } catch (_) {}
    }

    function bindUiEvents() {
        if (typeof document === 'undefined') return;
        root.TVChainInspectorCard?.bindHandlers?.({
            onUnpin: () => { _pinnedChainKey = ''; syncPriceScaleFocus(); requestRepaint(); },
            onStep: stepPinned,
            onPickXhair: () => {
                if (!_xhairMatches.length) return;
                _pinnedChainKey = _xhairMatches[_xhairMatches.length - 1].key || _xhairMatches[_xhairMatches.length - 1].id;
                syncPriceScaleFocus();
                requestRepaint();
            },
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && _pinnedChainKey) { _pinnedChainKey = ''; requestRepaint(); }
        });
        const host = document.getElementById('tv_chart_container');
        if (host && !host._tvChainClickBound) {
            host._tvChainClickBound = true;
            host.addEventListener('click', (e) => {
                if (!_enabled) return;
                if (e.target?.closest?.(`#${PILL_ID}, #tv-chain-card, #tv-chain-xhair-chip`)) return;
                if (_hoveredChainKey) {
                    _pinnedChainKey = _pinnedChainKey === _hoveredChainKey ? '' : _hoveredChainKey;
                    requestRepaint();
                } else if (_pinnedChainKey) {
                    _pinnedChainKey = '';
                    requestRepaint();
                }
            }, true);
        }
    }

    function register() {
        const r = root.TVStudyDrawRenderer;
        if (!r || typeof r.registerOverlay !== 'function') return false;
        r.registerOverlay(OVERLAY_KEY, { draw: drawOverlay, onHoverGroup, onClickGroup, onEscape });
        const ch = getActiveChart();
        if (ch && typeof r.ensureAttached === 'function') r.ensureAttached(ch);
        return true;
    }

    function init() {
        if (_wired) { register(); bindCrosshair(); syncPill(); requestRepaint(); return; }
        _wired = true;
        _enabled = loadEnabled();
        register();
        bindUiEvents();
        bindCrosshair();
        syncPill();
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('tv:studyDrawReady', () => { register(); bindCrosshair(); syncPill(); requestRepaint(); });
            root.addEventListener('tv:chartReady', () => { register(); bindCrosshair(); syncPill(); requestRepaint(); });
            root.addEventListener('strategy_performance_updated', () => { _cachedSrcRef = null; register(); syncPill(); requestRepaint(); });
            root.addEventListener('strategy_list_updated', () => { register(); syncPill(); });
            root.addEventListener('tv_strategy_chart_ctx_changed', () => { _pinnedChainKey = ''; _xhairMatches = []; restorePriceScale(); root.TVChainInspectorCard?.hideAll?.(); bindCrosshair(); syncPill(); requestRepaint(); });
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
