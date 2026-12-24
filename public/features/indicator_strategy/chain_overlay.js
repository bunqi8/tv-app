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
    let _hoveredPointIdx = -1;
    let _hoverSource = ''; // 'rail' | 'marker' (prevents price-scale auto-fit flicker on candle hover!)
    let _dismissedHoverKey = ''; // suppresses re-fit after Escape / ✕ until cursor moves to another rail
    let _pinnedChainKey = '';
    let _pinnedPointIdx = -1;
    let _lastClusters = [];
    let _clusterByPt = new Map();
    let _lastCurSym = '$';
    let _activeClusterItems = [];
    let _activeClusterIdx = 0;
    let _lastCanvasClickAt = 0, _hoverLeaveTimer = 0;
    let _xhairMatches = [];
    let _xhairMs = 0;
    let _xhairChart = null;
    let _xhairRaf = 0;
    let _cachedSrcRef = null;
    let _cachedStrat = '';
    let _cachedIndex = null;
    let _cachedOpenAt = 0;
    let _savedPs = null;   // { psApi, autoScale, from, to, key }
    let _restoringPs = null;
    let _psAnimRaf = 0;
    let _psFittedKey = '';
    let _psFittedRange = null; // { from, to } to detect manual zoom/resize drift
    let _lastLayout = { paneH: 520, railH: 66, insets: { left: 56, bottom: 68, right: 74 } };
    const EYE_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const EYE_OFF_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.4 17.4 0 0 1-2.3 3.2"/><path d="M6.6 6.6A17.7 17.7 0 0 0 2 12s3.6 7 10 7a10.4 10.4 0 0 0 5.4-1.5"/><path d="M9.9 9.9a3 3 0 1 0 4.2 4.2"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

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

    function fitPriceScaleForChain(ch, force = false) {
        if (!ch || !(ch.sl > 0 || ch.tp > 0 || ch.beTrigger > 0)) return;
        const ck = ch.key || ch.id;
        const psApi = getPsApi();
        if (!psApi) return;
        const cur = psApi.getVisiblePriceRange?.();
        if (!cur || !Number.isFinite(cur.from) || !Number.isFinite(cur.to)) return;
        // Skip only if we already fitted this exact chain AND the user didn't zoom/resize away
        if (!force && _psFittedKey === ck) {
            if (!_psFittedRange) return;
            const fSpan = Math.max(1e-6, _psFittedRange.to - _psFittedRange.from);
            const drift = Math.max(Math.abs(cur.from - _psFittedRange.from), Math.abs(cur.to - _psFittedRange.to));
            if (drift < fSpan * 0.08) return;
        }
        const base = (_savedPs && _savedPs.psApi === psApi) ? _savedPs
            : ((_restoringPs && _restoringPs.psApi === psApi) ? _restoringPs : {
                psApi,
                autoScale: typeof psApi.isAutoScale === 'function' ? Boolean(psApi.isAutoScale()) : true,
                from: cur.from,
                to: cur.to,
            });
        const chainPrices = [];
        if (ch.sl > 0) chainPrices.push(ch.sl);
        if (ch.tp > 0) chainPrices.push(ch.tp);
        if (ch.origTp > 0) chainPrices.push(ch.origTp);
        if (ch.beTrigger > 0) chainPrices.push(ch.beTrigger);
        const M = root.TVChainOverlayMath;
        const sampleLegs = (M && typeof M.sampleVisibleLegs === 'function') ? M.sampleVisibleLegs(ch.legs, 60) : (Array.isArray(ch.legs) ? ch.legs.slice(0, 60) : []);
        for (let i = 0; i < sampleLegs.length; i++) {
            if (sampleLegs[i].ep > 0) chainPrices.push(sampleLegs[i].ep);
            if (sampleLegs[i].xp > 0) chainPrices.push(sampleLegs[i].xp);
        }
        if (!chainPrices.length) return;
        const fit = M && typeof M.computeChainPriceRange === 'function'
            ? M.computeChainPriceRange(force ? { from: cur.from, to: cur.to } : base, chainPrices, _lastLayout)
            : { changed: false };
        if (!fit.changed) {
            if (_savedPs && !force) restorePriceScale();
            _psFittedKey = ck;
            _psFittedRange = { from: cur.from, to: cur.to };
            return;
        }
        _restoringPs = null;
        _savedPs = base;
        _psFittedKey = ck;
        _psFittedRange = { from: fit.from, to: fit.to };
        try { if (typeof psApi.setAutoScale === 'function') psApi.setAutoScale(false); } catch (_) {}
        animatePriceRange(psApi, fit.from, fit.to);
    }

    function restorePriceScale() {
        _psFittedKey = '';
        _psFittedRange = null;
        if (!_savedPs) return;
        const saved = _savedPs;
        _savedPs = null;
        _restoringPs = saved;
        animatePriceRange(saved.psApi, saved.from, saved.to, () => {
            if (_restoringPs === saved) _restoringPs = null;
            if (saved.autoScale && typeof saved.psApi.setAutoScale === 'function') {
                try { saved.psApi.setAutoScale(true); } catch (_) {}
            }
        });
    }

    function syncNativeStudyPlotShapes(info, hideShapes) {
        return root.TVChainProtocol?.syncNativeStudyPlotShapes?.(info?.name || '', hideShapes) || false;
    }

    function parseGroup(raw) {
        const s = String(raw || '');
        if (!s.startsWith('ov:')) return { src: '', key: '', ptIdx: -1, clusterIdx: -1 };
        const rest = s.slice(3);
        if (rest.startsWith('g:')) {
            const ci = Number(rest.slice(2));
            return { src: 'cluster', key: '', ptIdx: -1, clusterIdx: Number.isFinite(ci) ? ci : -1 };
        }
        const bar = rest.lastIndexOf('|');
        const body = bar >= 0 ? rest.slice(0, bar) : rest;
        const ptIdx = bar >= 0 ? (Number.isFinite(Number(rest.slice(bar + 1))) ? Number(rest.slice(bar + 1)) : -1) : -1;
        if (body.startsWith('r:')) return { src: 'rail', key: body.slice(2), ptIdx: -1, clusterIdx: -1 };
        if (body.startsWith('p:') || body.startsWith('m:')) return { src: 'marker', key: body.slice(2), ptIdx, clusterIdx: -1 };
        return { src: 'rail', key: body, ptIdx: -1, clusterIdx: -1 };
    }

    function syncPriceScaleFocus(force = false) {
        // Auto-fit price scale ONLY when pinned (clicked) OR hovered from the stationary bottom rail!
        // Never shift price scale on transient candle-marker hover (otherwise marker moves out from under cursor -> flicker).
        const hoverOk = _hoverSource === 'rail' && _hoveredChainKey && _hoveredChainKey !== _dismissedHoverKey;
        const key = _pinnedChainKey || (hoverOk ? _hoveredChainKey : '');
        if (!key || !_enabled || !_cachedIndex) { restorePriceScale(); return; }
        const ch = _cachedIndex.items.find((x) => (x.key || x.id) === key);
        if (ch) fitPriceScaleForChain(ch, force);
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
            _hoveredChainKey = ''; _hoveredPointIdx = -1; _hoverSource = ''; _pinnedChainKey = ''; _pinnedPointIdx = -1;
            _activeClusterItems = []; _activeClusterIdx = 0; _xhairMatches = [];
            const activeInfo = resolveActiveResult();
            if (activeInfo) syncNativeStudyPlotShapes(activeInfo, false);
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
        const cardApi = root.TVChainInspectorCard;
        if (!show) {
            if (el) el.style.display = 'none';
            cardApi?.positionHud?.({ visible: false });
            cardApi?.hideAll?.();
            return;
        }
        const host = cardApi?.ensureHud?.() || document.getElementById('tv_chart_container') || document.body;
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = PILL_ID;
            el.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:20px;height:18px;padding:0;border:0;border-radius:999px;background:transparent;cursor:pointer;transition:all .12s;flex-shrink:0;';
            el.onclick = (e) => { e.stopPropagation(); setEnabled(!_enabled); };
            host.appendChild(el);
        } else if (host.id === 'tv-chain-hud' && el.parentNode !== host) {
            host.appendChild(el);
        }
        const dark = Boolean(root.TVStudyDrawRenderer ? root.TVStrategyPanelUI?.isDark?.() : false);
        el.style.display = 'inline-flex';
        el.style.color = _enabled ? (dark ? '#34d399' : '#047857') : (dark ? '#94a3b8' : '#64748b');
        const wantSvg = _enabled ? EYE_SVG : EYE_OFF_SVG;
        if (el.getAttribute?.('data-on') !== (_enabled ? '1' : '0')) {
            el.setAttribute?.('data-on', _enabled ? '1' : '0');
            el.innerHTML = wantSvg;
        }
        el.title = _enabled ? 'Hide trade chain rails' : 'Show trade chain rails';
        const ins = _lastLayout.insets || { bottom: 68, right: 74 };
        cardApi?.positionHud?.({ visible: true, isDark: dark, right: _enabled ? ins.right + 20 : ins.right + 2, bottom: ins.bottom + 3 });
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
        if (buf?.plotHidden) return null;
        const st = root.TVChainProtocol?.getStudyChartState?.(name);
        if (st?.hasChart && (!st.onChart || !st.visible)) return null;
        const res = root.StrategyEngine?.resultsByStrategy?.get?.(name)
            || (root.StrategyTesterUI?.currentData?.strategyName === name ? root.StrategyTesterUI.currentData : null);
        if (!res) return null;
        const targetSym = normBaseSym(buf?.targetSym || res?.config?.symbol || '');
        const targetRes = normRes(buf?.targetRes || '');
        const curSym = br?.resolveDisplayCurrency?.(name) === 'INR' ? '₹' : '$';
        const dispRes = root.TVLiveSession?.filterResultForDisplay?.(name, res) || res;
        return { name, res: dispRes, targetSym, targetRes, curSym };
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

    function getPaneInsets(canvas) {
        try {
            if (typeof document === 'undefined') return { left: 56, bottom: 68, right: 74 };
            const host = document.getElementById('tv_chart_container');
            if (!host) return { left: 56, bottom: 68, right: 74 };
            const hr = host.getBoundingClientRect();
            const cr = canvas && typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
            if (cr && cr.width > 50 && cr.height > 50) {
                const inIframe = canvas.ownerDocument && canvas.ownerDocument !== document;
                const fr = inIframe ? (host.querySelector('iframe')?.getBoundingClientRect() || hr) : { left: 0, top: 0 };
                const left = Math.max(8, Math.round((fr.left + cr.left - hr.left) + 8));
                const bottom = Math.max(30, Math.round(hr.bottom - (fr.top + cr.bottom)));
                const right = Math.max(54, Math.round(hr.right - (fr.left + cr.right)) + 4);
                return { left, bottom, right };
            }
        } catch (_) {}
        return { left: 56, bottom: 68, right: 74 };
    }

    function drawOverlay(ctx, axes, paneW, paneH, scratch, _visFromSec, pushHit, isDark, curSym, curRes) {
        if (!_enabled) return;
        const M = root.TVChainOverlayMath;
        const sdMath = root.TVStudyDrawMath;
        if (!M || !sdMath) return;
        const info = resolveActiveResult();
        if (!info) { root.TVChainInspectorCard?.hideAll?.(); return; }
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
        const prevH = _lastLayout.paneH;
        const insetsNow = getPaneInsets(ctx && ctx.canvas);
        _lastLayout = { paneH, railH, insets: insetsNow };
        root.TVChainInspectorCard?.positionHud?.({ visible: true, isDark, right: insetsNow.right + 20, bottom: insetsNow.bottom + 3 });
        if (Math.abs(paneH - prevH) > 40 && _pinnedChainKey) {
            _psFittedKey = '';
            syncPriceScaleFocus(true);
        }
        const ts = axes.ts, ps = axes.ps, fv = axes.firstVal, items = axes.items, stepSec = scratch.stepSec;
        const activeKey = _pinnedChainKey || (_hoveredChainKey && _hoveredChainKey !== _dismissedHoverKey ? _hoveredChainKey : '');
        const hasCard = Boolean(root.TVChainInspectorCard);
        const idleMarkers = [], activeHotPts = [];
        let activeChainObj = null;
        let activeChainPts = null;
        syncNativeStudyPlotShapes(info, true);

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
            const railGrp = `ov:r:${chKey}`;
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
            const drawLegs = typeof M.sampleVisibleLegs === 'function' ? M.sampleVisibleLegs(ch.legs, 60) : ch.legs;
            if (lod !== 'far') {
                ctx.globalAlpha = dim ? 0.12 : 0.98;
                ctx.fillStyle = 'rgba(255,255,255,0.82)';
                for (let li = 0; li < drawLegs.length; li++) {
                    const et = drawLegs[li].etMs;
                    if (et < win.visFromMs || et > win.visToMs) continue;
                    const lx = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, et);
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
            pushHit(scratch, sx, ly - 2, ex, ly + laneH + 2, tip, railGrp);

            // Collect ALL visible idle execution points (including active/hot chain so clusters NEVER shift or flicker on hover!)
            if (lod !== 'far' || isHot) {
                const chainPts = typeof M.buildChainPoints === 'function' ? M.buildChainPoints(ch, info.curSym, isHot ? 60 : 20) : [];
                if (isHot) activeChainPts = chainPts;
                for (let pi = 0; pi < chainPts.length; pi++) {
                    const pt = chainPts[pi];
                    if (pt.timeMs < win.visFromMs || pt.timeMs > win.visToMs) continue;
                    const px = resolveXMs(ts, items, sdMath, stepSec, win.lastIdx, pt.timeMs);
                    const py = pt.price > 0 ? sdMath.clampCoord(ps.priceToCoordinate(pt.price, fv), 16000) : NaN;
                    if (!Number.isFinite(px) || !Number.isFinite(py) || px < -10 || px > (isHot ? paneW : plotW) + 10) continue;
                    if (isHot) activeHotPts.push({ chKey, pt, px, py, tip });
                    if (pt.idle && px <= plotW + 10) idleMarkers.push({ ch, chKey, pt, px, py, tip });
                }
            }
            if (isHot && root.TVChainSpotlightDraw?.drawSpotlight) {
                const activePtIdx = (_pinnedChainKey === chKey && _pinnedPointIdx >= 0) ? _pinnedPointIdx : (_hoveredChainKey === chKey ? _hoveredPointIdx : -1);
                root.TVChainSpotlightDraw.drawSpotlight(ctx, {
                    ch, M, sdMath, ps, fv, ts, items, stepSec, lastIdx: win.lastIdx,
                    resolveXMs, sx, ex, startClipped, endClipped, plotW, railTop,
                    isDark, curSym: info.curSym, fontBase, selectedPointIdx: activePtIdx, chainPoints: activeChainPts,
                });
            }
        }
        // Stationary clustering: 2-3 overlapping points fan out into non-overlapping slots with zero hover shift/flicker
        const clusters = typeof M.clusterIdleMarkers === 'function' ? M.clusterIdleMarkers(idleMarkers, 11) : [];
        _lastClusters = clusters; _lastCurSym = info.curSym || '$'; _clusterByPt.clear();
        const drawGlyph = root.TVChainSpotlightDraw?.drawPointGlyph, drawFan = root.TVChainSpotlightDraw?.drawClusterFan, drawBadge = root.TVChainSpotlightDraw?.drawClusterBadge;
        const dimIdle = Boolean(activeKey), activePtIdxCur = activeKey ? ((_pinnedChainKey === activeKey && _pinnedPointIdx >= 0) ? _pinnedPointIdx : (_hoveredChainKey === activeKey ? _hoveredPointIdx : -1)) : -1;
        const activePtKey = activeKey && activePtIdxCur >= 0 ? `${activeKey}|${activePtIdxCur}` : '';
        const clusteredKeys = new Set();
        ctx.globalAlpha = dimIdle ? 0.12 : 0.94;
        for (let ci = 0; ci < clusters.length; ci++) {
            const cl = clusters[ci];
            if (cl.count === 1) {
                const m = cl.primary;
                if (m.chKey === activeKey) continue; // drawSpotlight already renders active chain's solo points
                if (drawGlyph) drawGlyph(ctx, m.pt, cl.px, cl.py, { hot: false, selected: false, isDark });
                pushHit(scratch, cl.px - 11, cl.py - 11, cl.px + 11, cl.py + 11, hasCard ? '' : `${m.pt.detail}\n${m.tip}`, `ov:p:${m.chKey}|${m.pt.idx}`);
                continue;
            }
            const chips = typeof M.buildClusterChipItems === 'function' ? M.buildClusterChipItems(cl.items, info.curSym) : cl.items.map((m) => ({ chKey: m.chKey, ptIdx: m.pt.idx, glyph: m.pt.glyph, label: m.ch.id }));
            const fan = (lod !== 'far' && cl.count <= 3 && drawFan && typeof M.layoutClusterFan === 'function') ? M.layoutClusterFan(cl, 3, 14, plotW) : null;
            const hasActive = cl.items.some((m) => m.chKey === activeKey);
            for (let k = 0; k < cl.items.length; k++) clusteredKeys.add(`${cl.items[k].chKey}|${cl.items[k].pt.idx}`);
            if (fan) {
                drawFan(ctx, fan, isDark, { dim: dimIdle && !hasActive, activePtKey: hasActive ? activePtKey : '' });
                for (let s = 0; s < fan.slots.length; s++) {
                    const sl = fan.slots[s], m = sl.m, half = fan.step * 0.5;
                    _clusterByPt.set(`${m.chKey}|${m.pt.idx}`, chips);
                    pushHit(scratch, sl.fx - half, sl.fy - 11, sl.fx + half, sl.fy + 11, hasCard ? '' : `${m.pt.detail}\n${m.tip}`, `ov:p:${m.chKey}|${m.pt.idx}`);
                }
            } else {
                if (drawBadge) drawBadge(ctx, cl, isDark, fontBase, { dim: dimIdle && !hasActive, hot: hasActive });
                pushHit(scratch, cl.px - 14, cl.py - 12, cl.px + 14, cl.py + 12, hasCard ? '' : `${cl.count} overlapping — hover or click to pick`, `ov:g:${ci}`);
            }
        }
        // Push non-clustered active-chain point hitboxes (never overwrite stationary fanned slot hitboxes!)
        for (let i = 0; i < activeHotPts.length; i++) {
            const hp = activeHotPts[i];
            if (clusteredKeys.has(`${hp.chKey}|${hp.pt.idx}`)) continue;
            pushHit(scratch, hp.px - 11, hp.py - 11, hp.px + 11, hp.py + 11, hasCard ? '' : `${hp.pt.detail}\n${hp.tip}`, `ov:p:${hp.chKey}|${hp.pt.idx}`);
        }
        ctx.restore();

        if (hasCard) {
            const cardObj = activeChainObj || (activeKey ? index.items.find((x) => (x.key || x.id) === activeKey) : null);
            const ci = cardObj && _xhairMatches.length ? _xhairMatches.findIndex((x) => (x.key || x.id) === (cardObj.key || cardObj.id)) : -1;
            const insets = getPaneInsets(ctx && ctx.canvas);
            const cardPtIdx = cardObj ? ((_pinnedChainKey === (cardObj.key || cardObj.id) && _pinnedPointIdx >= 0) ? _pinnedPointIdx : (_hoveredChainKey === (cardObj.key || cardObj.id) ? _hoveredPointIdx : -1)) : -1;
            root.TVChainInspectorCard.renderCard(cardObj ? M.buildChainCardModel(cardObj, info.curSym, cardPtIdx) : null, {
                pinned: Boolean(_pinnedChainKey && cardObj), isDark, railH, paneBottom: insets.bottom, paneLeft: insets.left,
                cycleIndex: ci >= 0 ? ci : 0, cycleCount: ci >= 0 ? _xhairMatches.length : 0,
                clusterItems: _activeClusterItems.length > 1 ? _activeClusterItems : [], clusterIdx: _activeClusterIdx,
            });
        }
    }

    function chipsForCluster(cl) {
        const M = root.TVChainOverlayMath;
        return typeof M?.buildClusterChipItems === 'function' ? M.buildClusterChipItems(cl.items, _lastCurSym) : cl.items.map((m) => ({ chKey: m.chKey, ptIdx: m.pt.idx, glyph: m.pt.glyph, label: m.ch.id }));
    }

    function syncClusterForPoint(chKey, ptIdx) {
        const hit = _clusterByPt.get(`${chKey}|${ptIdx}`);
        if (hit && hit.length > 1) { _activeClusterItems = hit; _activeClusterIdx = Math.max(0, hit.findIndex((it) => it.chKey === chKey && it.ptIdx === ptIdx)); return; }
        const keep = _activeClusterItems.findIndex((it) => it.chKey === chKey && it.ptIdx === ptIdx);
        if (keep >= 0) _activeClusterIdx = keep;
        else { _activeClusterItems = []; _activeClusterIdx = 0; }
    }

    function onHoverGroup(groupId) {
        if (_hoverLeaveTimer) { clearTimeout(_hoverLeaveTimer); _hoverLeaveTimer = 0; }
        const parsed = parseGroup(groupId);
        if (parsed.src === 'cluster') {
            const cl = _lastClusters[parsed.clusterIdx], first = cl?.primary;
            if (!first) return;
            _activeClusterItems = chipsForCluster(cl); _activeClusterIdx = 0;
            if (_hoveredChainKey === first.chKey && _hoveredPointIdx === first.pt.idx && _hoverSource === 'cluster') return;
            _hoveredChainKey = first.chKey; _hoveredPointIdx = first.pt.idx; _hoverSource = 'cluster';
            requestRepaint(); return;
        }
        if (!parsed.key && !_pinnedChainKey && _activeClusterItems.length > 1) {
            _hoverLeaveTimer = setTimeout(() => { _hoverLeaveTimer = 0; _hoveredChainKey = ''; _hoveredPointIdx = -1; _hoverSource = ''; _activeClusterItems = []; _activeClusterIdx = 0; syncPriceScaleFocus(); requestRepaint(); }, 320);
            return;
        }
        if (parsed.src === 'marker' && parsed.key) syncClusterForPoint(parsed.key, parsed.ptIdx);
        else if (!_pinnedChainKey && !parsed.key) { _activeClusterItems = []; _activeClusterIdx = 0; }
        if (parsed.key !== _dismissedHoverKey) _dismissedHoverKey = '';
        if (parsed.key === _hoveredChainKey && parsed.src === _hoverSource && parsed.ptIdx === _hoveredPointIdx) return;
        _hoveredChainKey = parsed.key; _hoveredPointIdx = parsed.ptIdx; _hoverSource = parsed.src;
        syncPriceScaleFocus(); requestRepaint();
    }

    function onClickGroup(groupId) {
        if (!_enabled) return;
        if (_hoverLeaveTimer) { clearTimeout(_hoverLeaveTimer); _hoverLeaveTimer = 0; }
        _lastCanvasClickAt = Date.now();
        const parsed = parseGroup(groupId);
        if (parsed.src === 'cluster') {
            const cl = _lastClusters[parsed.clusterIdx];
            if (!cl || !cl.items?.length) return;
            const list = chipsForCluster(cl);
            const sameCluster = _activeClusterItems.length === list.length && list.every((it, i) => _activeClusterItems[i]?.chKey === it.chKey && _activeClusterItems[i]?.ptIdx === it.ptIdx);
            _activeClusterItems = list;
            _activeClusterIdx = sameCluster ? ((_activeClusterIdx + 1) % list.length) : 0;
            const pick = _activeClusterItems[_activeClusterIdx];
            _dismissedHoverKey = ''; _pinnedChainKey = pick.chKey; _pinnedPointIdx = pick.ptIdx;
            syncPriceScaleFocus(true); requestRepaint();
            return;
        }
        if (parsed.key) {
            if (parsed.src === 'marker') syncClusterForPoint(parsed.key, parsed.ptIdx);
            else { _activeClusterItems = []; _activeClusterIdx = 0; }
            if (_pinnedChainKey === parsed.key && parsed.ptIdx === _pinnedPointIdx) {
                _pinnedChainKey = ''; _pinnedPointIdx = -1; _dismissedHoverKey = _hoveredChainKey; syncPriceScaleFocus();
            } else {
                _dismissedHoverKey = ''; _pinnedChainKey = parsed.key; _pinnedPointIdx = parsed.ptIdx; syncPriceScaleFocus(true);
            }
            requestRepaint();
        } else if (_pinnedChainKey) {
            _activeClusterItems = []; _activeClusterIdx = 0;
            _pinnedChainKey = ''; _pinnedPointIdx = -1; _dismissedHoverKey = _hoveredChainKey;
            syncPriceScaleFocus(); requestRepaint();
        }
    }

    function onEscape() {
        if (!_pinnedChainKey && !_hoveredChainKey) return;
        _pinnedChainKey = ''; _pinnedPointIdx = -1; _activeClusterItems = []; _activeClusterIdx = 0;
        _dismissedHoverKey = _hoveredChainKey;
        syncPriceScaleFocus(); requestRepaint();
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
            onUnpin: () => { if (_hoverLeaveTimer) { clearTimeout(_hoverLeaveTimer); _hoverLeaveTimer = 0; } _pinnedChainKey = ''; _pinnedPointIdx = -1; _activeClusterItems = []; _activeClusterIdx = 0; _dismissedHoverKey = _hoveredChainKey; syncPriceScaleFocus(); requestRepaint(); },
            onCardEnter: () => { if (_hoverLeaveTimer) { clearTimeout(_hoverLeaveTimer); _hoverLeaveTimer = 0; } },
            onStep: stepPinned,
            onPickCluster: (idx) => {
                if (_hoverLeaveTimer) { clearTimeout(_hoverLeaveTimer); _hoverLeaveTimer = 0; }
                const it = _activeClusterItems[idx];
                if (!it) return;
                _activeClusterIdx = idx; _pinnedChainKey = it.chKey; _pinnedPointIdx = it.ptIdx;
                syncPriceScaleFocus(true); requestRepaint();
            },
            onPickXhair: () => {
                if (!_xhairMatches.length) return;
                _pinnedChainKey = _xhairMatches[_xhairMatches.length - 1].key || _xhairMatches[_xhairMatches.length - 1].id;
                _pinnedPointIdx = -1;
                syncPriceScaleFocus();
                requestRepaint();
            },
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && _pinnedChainKey) onEscape();
        });
        const host = document.getElementById('tv_chart_container');
        if (host && !host._tvChainClickBound) {
            host._tvChainClickBound = true;
            host.addEventListener('click', (e) => {
                if (!_enabled || (Date.now() - _lastCanvasClickAt) < 300) return;
                if (e.target?.closest?.(`#${PILL_ID}, #tv-chain-card, #tv-chain-xhair-chip`)) return;
                if (_hoveredChainKey) {
                    if (_pinnedChainKey === _hoveredChainKey && _pinnedPointIdx === _hoveredPointIdx) { _pinnedChainKey = ''; _pinnedPointIdx = -1; }
                    else { _pinnedChainKey = _hoveredChainKey; _pinnedPointIdx = _hoveredPointIdx; }
                    syncPriceScaleFocus();
                    requestRepaint();
                } else if (_pinnedChainKey) {
                    _pinnedChainKey = ''; _pinnedPointIdx = -1; _activeClusterItems = []; _activeClusterIdx = 0;
                    syncPriceScaleFocus();
                    requestRepaint();
                }
            }, true);
        }
    }

    let _unsubStudy = null;
    function watchStudy() {
        const name = (root.TVStrategyTesterBridge?.getActiveStrategyName?.() || '').trim();
        if (_unsubStudy) { try { _unsubStudy(); } catch (_) {} _unsubStudy = null; }
        if (name && root.TVChainProtocol?.watchStudyLifecycle) _unsubStudy = root.TVChainProtocol.watchStudyLifecycle(name, () => {
            if (!resolveActiveResult()) { _hoveredChainKey = ''; _hoveredPointIdx = -1; _pinnedChainKey = ''; _pinnedPointIdx = -1; _activeClusterItems = []; _activeClusterIdx = 0; restorePriceScale(); }
            syncPill(); requestRepaint();
        });
    }
    function register() {
        const r = root.TVStudyDrawRenderer, ch = getActiveChart();
        if (!r || typeof r.registerOverlay !== 'function') return false;
        r.registerOverlay(OVERLAY_KEY, { draw: drawOverlay, onHoverGroup, onClickGroup, onEscape });
        if (ch && typeof r.ensureAttached === 'function') r.ensureAttached(ch);
        return true;
    }
    function init() {
        if (_wired) { register(); bindCrosshair(); watchStudy(); syncPill(); requestRepaint(); return; }
        _wired = true; _enabled = loadEnabled(); register(); bindUiEvents(); bindCrosshair(); watchStudy(); syncPill();
        if (typeof root.addEventListener !== 'function') return;
        const resync = () => { register(); bindCrosshair(); watchStudy(); syncPill(); requestRepaint(); };
        root.addEventListener('tv:studyDrawReady', resync);
        root.addEventListener('tv:chartReady', resync);
        root.addEventListener('strategy_performance_updated', () => { _cachedSrcRef = null; resync(); });
        root.addEventListener('tv_live_session_changed', () => { _cachedSrcRef = null; resync(); });
        root.addEventListener('tv_bar_replay_cut_changed', () => { _cachedSrcRef = null; resync(); });
        root.addEventListener('strategy_list_updated', () => { register(); watchStudy(); syncPill(); });
        root.addEventListener('tv_strategy_chart_ctx_changed', (ev) => {
            if (ev?.detail?.reason !== 'plot_toggle' || ev?.detail?.plotEnabled === false) {
                _hoveredChainKey = ''; _hoveredPointIdx = -1; _hoverSource = ''; _pinnedChainKey = ''; _pinnedPointIdx = -1; _activeClusterItems = []; _activeClusterIdx = 0; _xhairMatches = [];
                if (ev?.detail?.plotEnabled === false) { const ai = resolveActiveResult(); if (ai) syncNativeStudyPlotShapes(ai, false); }
                restorePriceScale(); root.TVChainInspectorCard?.hideAll?.();
            }
            bindCrosshair(); watchStudy(); syncPill(); requestRepaint();
        });
    }
    const api = { OVERLAY_KEY, LS_KEY, PILL_ID, isEnabled: () => _enabled, setEnabled, toggle: () => setEnabled(!_enabled), syncPill, requestRepaint, init };
    if (root) root.TVChainOverlay = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
