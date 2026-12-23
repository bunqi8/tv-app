// High-frequency Safe Hover Zone & Order Bracket Rail renderer.
// Eliminates forced synchronous reflows, per-frame innerHTML rebuilds, and layout-thrashing
// left/top mutations by caching layout reads and positioning with GPU translate3d().
(function (globalScope) {
    'use strict';

    const OV_POPUP_SELECTOR = ':scope > *, [role="menu"], [role="listbox"], [role="dialog"], [data-dialog-name], [class*="menu"], [class*="popup"], [class*="dialog"]';
    const DOCK_IDS = ['tv-native-onchart-trade-widget', 'tv-mt5-onchart-widget'];
    const RAIL_Z_TTL_MS = 120;
    const DOCK_RECT_TTL_MS = 160;
    const FLOAT_RECT_TTL_MS = 48;

    function nowMs() {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    }

    function createCache() {
        return {
            iframe: null,
            ovRoot: null,
            railZ: 8,
            railZChildCount: -1,
            railZAt: 0,
            dockDoc: null,
            dockEls: [],
            dockRects: null,
            dockKey: '',
            dockRectsAt: 0,
            floatKey: '',
            floatRects: [],
            floatRectsAt: 0,
        };
    }

    function getCachedIframe(doc, cache) {
        if (!doc || typeof doc.querySelector !== 'function') return null;
        if (cache && cache.iframe && cache.iframe.isConnected) return cache.iframe;
        const ifr = doc.querySelector('#tv_chart_container iframe')
            || doc.querySelector('iframe[id^="tradingview_"]')
            || doc.querySelector('iframe');
        if (cache) cache.iframe = ifr || null;
        return ifr || null;
    }

    function computeRailZ(iframeDoc, ovRoot, cache, ts) {
        if (!ovRoot || (ovRoot.childElementCount === 0)) {
            if (cache) {
                cache.ovRoot = ovRoot || null;
                cache.railZ = 8;
                cache.railZChildCount = 0;
                cache.railZAt = ts;
            }
            return 8;
        }
        const cc = Number(ovRoot.childElementCount || 0);
        if (cache && cache.ovRoot === ovRoot && cache.railZChildCount === cc && (ts - cache.railZAt) < RAIL_Z_TTL_MS) {
            return cache.railZ;
        }
        let railZ = 8;
        try {
            const winRef = (iframeDoc && iframeDoc.defaultView) || (typeof window !== 'undefined' ? window : null);
            if (winRef && typeof winRef.getComputedStyle === 'function') {
                let minOvZ = Infinity;
                let hasUnindexedOv = false;
                const ovRootZ = parseInt(winRef.getComputedStyle(ovRoot).zIndex || '', 10);
                if (Number.isFinite(ovRootZ) && ovRootZ > 0) minOvZ = Math.min(minOvZ, ovRootZ);
                const ovPopups = typeof ovRoot.querySelectorAll === 'function' ? ovRoot.querySelectorAll(OV_POPUP_SELECTOR) : [];
                for (let oi = 0; oi < ovPopups.length; oi++) {
                    const oEl = ovPopups[oi];
                    if (!oEl) continue;
                    const oCs = winRef.getComputedStyle(oEl);
                    if (!oCs || oCs.display === 'none' || oCs.visibility === 'hidden' || oCs.pointerEvents === 'none' || Number(oCs.opacity || 1) < 0.05) continue;
                    const oZ = parseInt(oCs.zIndex || '', 10);
                    if (Number.isFinite(oZ) && oZ > 0) {
                        minOvZ = Math.min(minOvZ, oZ);
                    } else if (typeof oEl.getBoundingClientRect === 'function') {
                        const oR = oEl.getBoundingClientRect();
                        if (oR && oR.width > 40 && oR.height > 40) hasUnindexedOv = true;
                    }
                }
                if (Number.isFinite(minOvZ)) {
                    railZ = Math.max(1, Math.min(8, minOvZ - 1));
                } else if (hasUnindexedOv) {
                    railZ = 'auto';
                }
            }
        } catch (_) {}
        if (cache) {
            cache.ovRoot = ovRoot;
            cache.railZ = railZ;
            cache.railZChildCount = cc;
            cache.railZAt = ts;
        }
        return railZ;
    }

    function measureFloatingSafeRects(doc, cvRect, ticket, isEditing, cache, ts) {
        if (!doc || !cvRect || typeof doc.getElementById !== 'function') return [];
        const ids = isEditing
            ? ['tv-line-hover-projection', 'tv-cluster-picker', 'tv-target-confirm-bar', 'tv-target-confirm-actions']
            : ['tv-line-hover-projection', 'tv-cluster-picker'];
        const visibleEls = [];
        let visMask = 0;
        for (let i = 0; i < ids.length; i++) {
            const el = doc.getElementById(ids[i]);
            if (!el || (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden'))) continue;
            visMask |= (1 << i);
            visibleEls.push({ id: ids[i], el });
        }
        if (visMask === 0) {
            if (cache) { cache.floatKey = ''; cache.floatRects = []; cache.floatRectsAt = ts; }
            return [];
        }
        const fKey = `${ticket}:${isEditing ? 1 : 0}:${visMask}:${Math.round(cvRect.left)}:${Math.round(cvRect.top)}`;
        if (cache && cache.floatKey === fKey && (ts - cache.floatRectsAt) < FLOAT_RECT_TTL_MS) {
            return cache.floatRects;
        }
        const ifr = getCachedIframe(doc, cache);
        const ifrRect = ifr && typeof ifr.getBoundingClientRect === 'function' ? ifr.getBoundingClientRect() : { left: 0, top: 0 };
        const originLeft = ifrRect.left + cvRect.left;
        const originTop = ifrRect.top + cvRect.top;
        const out = [];
        for (let i = 0; i < visibleEls.length; i++) {
            const item = visibleEls[i];
            const r = typeof item.el.getBoundingClientRect === 'function' ? item.el.getBoundingClientRect() : null;
            if (!r || !(r.width > 0) || !(r.height > 0)) continue;
            out.push({
                id: item.id,
                lx: Math.max(0, r.left - originLeft),
                rx: r.right - originLeft,
                ty: r.top - originTop,
                by: r.bottom - originTop,
            });
        }
        if (cache) {
            cache.floatKey = fKey;
            cache.floatRects = out;
            cache.floatRectsAt = ts;
        }
        return out;
    }

    function _collectOverlayItems(iframeDoc) {
        const items = [];
        for (let i = 0; i < DOCK_IDS.length; i++) {
            const el = iframeDoc.getElementById(DOCK_IDS[i]);
            if (el) items.push({ el, tight: false });
        }
        if (typeof iframeDoc.querySelector === 'function') {
            const tog = iframeDoc.querySelector('[data-qa-id="legend-toggler-wrapper"]');
            if (tog) items.push({ el: tog, tight: false });
            const sw = iframeDoc.querySelector('[data-qa-id="legend-sources-wrapper"]');
            if (sw && typeof sw.querySelectorAll === 'function') {
                const rows = sw.querySelectorAll('[class*="sources-"] > div');
                for (let i = 0; i < rows.length; i++) items.push({ el: rows[i], tight: true });
            }
        }
        return items;
    }

    function _measureOverlayRect(iframeDoc, item) {
        const el = item && item.el;
        if (!el || typeof el.getBoundingClientRect !== 'function') return null;
        const r = el.getBoundingClientRect();
        if (!r || !(r.height > 0)) return r;
        if (item.tight && typeof iframeDoc.createRange === 'function') {
            try {
                const rg = iframeDoc.createRange();
                rg.selectNodeContents(el);
                const tr = rg.getBoundingClientRect();
                if (tr && tr.width > 0 && tr.height > 0) return tr;
            } catch (_) {}
        }
        return r;
    }

    function syncDockOverlap(iframeDoc, zoneCfg, cRect, cache, ts) {
        try {
            if (!iframeDoc || typeof iframeDoc.getElementById !== 'function') return;
            const c = cache || createCache();
            const sw = typeof iframeDoc.querySelector === 'function' ? iframeDoc.querySelector('[data-qa-id="legend-sources-wrapper"] [class*="sources-"]') : null;
            const srcCnt = sw ? sw.childElementCount : 0;
            let docks = c.dockEls;
            if (c.dockDoc !== iframeDoc || c.dockSrcCnt !== srcCnt || !docks.length || docks.some((it) => !it || !it.el || !it.el.isConnected)) {
                docks = _collectOverlayItems(iframeDoc);
                c.dockDoc = iframeDoc;
                c.dockSrcCnt = srcCnt;
                c.dockEls = docks;
                c.dockRects = null;
            }
            if (!docks.length) return;
            const docRef = typeof document !== 'undefined' ? document : null;
            const picker = docRef && typeof docRef.getElementById === 'function' ? docRef.getElementById('tv-cluster-picker') : null;
            const pVisible = Boolean(picker && picker.style && picker.style.display !== 'none' && typeof picker.getBoundingClientRect === 'function');
            const pRect = pVisible ? picker.getBoundingClientRect() : null;
            const ifr = pRect ? getCachedIframe(docRef, c) : null;
            const ifRect = (ifr && typeof ifr.getBoundingClientRect === 'function') ? ifr.getBoundingClientRect() : { left: 0, top: 0 };

            let effZone = zoneCfg;
            let effCRect = cRect;
            if (!effZone) {
                const zEl = iframeDoc.getElementById('tv-hover-safe-zone');
                const brk = iframeDoc.getElementById('tv-order-group-bracket');
                if (zEl && brk && zEl.style && brk.style && zEl.style.display !== 'none' && brk.style.display !== 'none' && typeof zEl.getBoundingClientRect === 'function') {
                    const zr = zEl.getBoundingClientRect();
                    if (zr && zr.width > 0 && zr.height > 0) {
                        effZone = { bx: zr.left, by: zr.top, bw: zr.width, bh: zr.height };
                        effCRect = { left: 0, top: 0 };
                    }
                }
            }

            const dockKey = `${cRect ? Math.round(cRect.width) : 0}:${cRect ? Math.round(cRect.height) : 0}`;
            if (!c.dockRects || c.dockRects.length !== docks.length || c.dockKey !== dockKey || (ts - c.dockRectsAt) >= DOCK_RECT_TTL_MS) {
                c.dockRects = docks.map((it) => _measureOverlayRect(iframeDoc, it));
                c.dockKey = dockKey;
                c.dockRectsAt = ts;
            }

            const zL = (effZone && effCRect) ? (effCRect.left + effZone.bx) : 0;
            const zR = (effZone && effCRect) ? (zL + effZone.bw) : 0;
            const zT = (effZone && effCRect) ? (effCRect.top + effZone.by) : 0;
            const zB = (effZone && effCRect) ? (zT + effZone.bh) : 0;
            const hasZ = Boolean(effZone && effCRect);
            const hasP = Boolean(pRect && pRect.width > 0 && pRect.height > 0);
            const pkL = hasP ? (pRect.left - ifRect.left) : 0;
            const pkR = hasP ? (pRect.right - ifRect.left) : 0;
            const pkT = hasP ? (pRect.top - ifRect.top) : 0;
            const pkB = hasP ? (pRect.bottom - ifRect.top) : 0;

            for (let i = 0; i < docks.length; i++) {
                const dockW = docks[i].el;
                const dr = c.dockRects[i];
                let hideDock = false;
                if (dr && dr.width > 0 && dr.height > 0) {
                    if (hasZ && !(zR < dr.left - 6 || zL > dr.right + 6 || zB < dr.top - 6 || zT > dr.bottom + 6)) {
                        hideDock = true;
                    }
                    if (!hideDock && hasP && !(pkR < dr.left - 4 || pkL > dr.right + 4 || pkB < dr.top - 4 || pkT > dr.bottom + 4)) {
                        hideDock = true;
                    }
                }
                if (Boolean(dockW._tvHiddenBySafeZone) === hideDock) continue;
                dockW._tvHiddenBySafeZone = hideDock;
                if (!dockW._tvSafeZoneTransSet) {
                    dockW._tvSafeZoneTransSet = true;
                    dockW.style.transition = 'opacity 0.14s ease';
                }
                dockW.style.opacity = hideDock ? '0' : '1';
                dockW.style.visibility = hideDock ? 'hidden' : 'visible';
                dockW.style.pointerEvents = hideDock ? 'none' : '';
            }
        } catch (_) {}
    }

    function hideRail(rail) {
        if (!rail) return;
        if (rail.style && rail.style.display !== 'none') rail.style.display = 'none';
        rail._tvLastCss = '';
        rail._tvDisp = 'none';
    }

    function updateRailContainer(rail, cRect, railZ) {
        if (!rail) return;
        const top = Math.round(cRect.top);
        const left = Math.round(cRect.left);
        const w = Math.round(cRect.width);
        const h = Math.round(cRect.height);
        const zStr = String(railZ);
        const nextCss = `${zStr}:${top}:${left}:${w}:${h}`;
        if (!rail._tvRailInit) {
            rail._tvRailInit = true;
            rail.style.cssText = `position:fixed;pointer-events:none;z-index:${zStr};top:${top}px;left:${left}px;width:${w}px;height:${h}px;display:block;overflow:hidden;contain:layout style;`;
            rail._tvZ = zStr; rail._tvTop = top; rail._tvLeft = left; rail._tvW = w; rail._tvH = h; rail._tvDisp = 'block';
            rail._tvLastCss = nextCss;
            return;
        }
        if (rail._tvLastCss !== nextCss) {
            rail._tvLastCss = nextCss;
            if (rail._tvZ !== zStr) { rail._tvZ = zStr; rail.style.zIndex = zStr; }
            if (rail._tvTop !== top) { rail._tvTop = top; rail.style.top = `${top}px`; }
            if (rail._tvLeft !== left) { rail._tvLeft = left; rail.style.left = `${left}px`; }
            if (rail._tvW !== w) { rail._tvW = w; rail.style.width = `${w}px`; }
            if (rail._tvH !== h) { rail._tvH = h; rail.style.height = `${h}px`; }
            if (rail._tvDisp !== 'block' || rail.style.display !== 'block') { rail._tvDisp = 'block'; rail.style.display = 'block'; }
        } else if (rail.style.display !== 'block') {
            rail._tvDisp = 'block';
            rail.style.display = 'block';
        }
    }

    function _syncZoneLabel(iframeDoc, zoneEl, zoneCfg) {
        const lblKey = zoneCfg.chipPos ? `${zoneCfg.chipPos}|${zoneCfg.chipBg}|${zoneCfg.brdCol}|${zoneCfg.tickCol}` : '';
        if (zoneEl._tvLastLblKey === lblKey) return;
        zoneEl._tvLastLblKey = lblKey;
        const lblEl = typeof zoneEl.querySelector === 'function' ? zoneEl.querySelector('[data-c="lbl"]') : null;
        if (zoneCfg.chipPos) {
            const lCss = `position:absolute;${zoneCfg.chipPos}padding:0 5px;border-radius:3px;background:${zoneCfg.chipBg};border:1px solid ${zoneCfg.brdCol};color:${zoneCfg.tickCol};font-size:9px;font-weight:600;line-height:13px;white-space:nowrap;`;
            if (lblEl) {
                lblEl.style.cssText = lCss;
            } else {
                const s = iframeDoc.createElement('span');
                s.setAttribute('data-c', 'lbl');
                s.textContent = 'Safe hover zone';
                s.style.cssText = lCss;
                zoneEl.appendChild(s);
            }
        } else if (lblEl && typeof lblEl.remove === 'function') {
            lblEl.remove();
        }
    }

    function _ensureZoneCorners(iframeDoc, zoneEl, zoneCfg) {
        const cKey = `${zoneCfg.tickCol}`;
        if (zoneEl._tvCornersKey === cKey) return;
        zoneEl._tvCornersKey = cKey;
        const corners = [
            ['tl', `position:absolute;top:-1px;left:-1px;width:8px;height:8px;border-top:2px solid ${cKey};border-left:2px solid ${cKey};border-top-left-radius:7px;`],
            ['tr', `position:absolute;top:-1px;right:-1px;width:8px;height:8px;border-top:2px solid ${cKey};border-right:2px solid ${cKey};border-top-right-radius:7px;`],
            ['bl', `position:absolute;bottom:-1px;left:-1px;width:8px;height:8px;border-bottom:2px solid ${cKey};border-left:2px solid ${cKey};border-bottom-left-radius:7px;`],
            ['br', `position:absolute;bottom:-1px;right:-1px;width:8px;height:8px;border-bottom:2px solid ${cKey};border-right:2px solid ${cKey};border-bottom-right-radius:7px;`],
        ];
        for (let i = 0; i < corners.length; i++) {
            const [tag, css] = corners[i];
            let el = typeof zoneEl.querySelector === 'function' ? zoneEl.querySelector(`[data-c="${tag}"]`) : null;
            if (!el) {
                el = iframeDoc.createElement('span');
                el.setAttribute('data-c', tag);
                zoneEl.appendChild(el);
            }
            el.style.cssText = css;
        }
    }

    function updateZoneElement(iframeDoc, zoneEl, zoneCfg) {
        if (!zoneEl) return false;
        if (!zoneCfg) {
            if (zoneEl.style.display === 'none') return false;
            zoneEl._tvLastZoneKey = '';
            zoneEl.removeAttribute('data-ticket');
            zoneEl.style.display = 'none';
            zoneEl.style.opacity = '0';
            return true;
        }
        const isNewZone = zoneEl.style.display === 'none' || zoneEl.getAttribute('data-ticket') !== zoneCfg.ticket;
        const nextZoneKey = `${zoneCfg.ticket}:${zoneCfg.bx}:${zoneCfg.by}:${zoneCfg.bw}:${zoneCfg.bh}:${zoneCfg.brdCol}:${zoneCfg.chipPos}`;
        if (!isNewZone && zoneEl._tvLastZoneKey === nextZoneKey) return false;

        zoneEl._tvLastZoneKey = nextZoneKey;
        if (!zoneEl._tvZoneInit) {
            zoneEl._tvZoneInit = true;
            zoneEl.style.cssText = `position:absolute;left:0;top:0;border-radius:8px;box-sizing:border-box;pointer-events:none;will-change:transform,opacity;border:1px dashed ${zoneCfg.brdCol};background:${zoneCfg.bgCol};width:${zoneCfg.bw}px;height:${zoneCfg.bh}px;transform:translate3d(${zoneCfg.bx}px,${zoneCfg.by}px,0);display:block;opacity:1;`;
            zoneEl._tvLastX = zoneCfg.bx; zoneEl._tvLastY = zoneCfg.by;
            zoneEl._tvLastW = zoneCfg.bw; zoneEl._tvLastH = zoneCfg.bh;
            zoneEl._tvLastBrd = zoneCfg.brdCol; zoneEl._tvLastBg = zoneCfg.bgCol;
        } else {
            if (zoneEl._tvLastX !== zoneCfg.bx || zoneEl._tvLastY !== zoneCfg.by) {
                zoneEl._tvLastX = zoneCfg.bx; zoneEl._tvLastY = zoneCfg.by;
                zoneEl.style.transform = `translate3d(${zoneCfg.bx}px,${zoneCfg.by}px,0)`;
            }
            if (zoneEl._tvLastW !== zoneCfg.bw) { zoneEl._tvLastW = zoneCfg.bw; zoneEl.style.width = `${zoneCfg.bw}px`; }
            if (zoneEl._tvLastH !== zoneCfg.bh) { zoneEl._tvLastH = zoneCfg.bh; zoneEl.style.height = `${zoneCfg.bh}px`; }
            if (zoneEl._tvLastBrd !== zoneCfg.brdCol) { zoneEl._tvLastBrd = zoneCfg.brdCol; zoneEl.style.borderColor = zoneCfg.brdCol; }
            if (zoneEl._tvLastBg !== zoneCfg.bgCol) { zoneEl._tvLastBg = zoneCfg.bgCol; zoneEl.style.background = zoneCfg.bgCol; }
        }
        _ensureZoneCorners(iframeDoc, zoneEl, zoneCfg);
        _syncZoneLabel(iframeDoc, zoneEl, zoneCfg);
        zoneEl.setAttribute('data-ticket', zoneCfg.ticket);
        if (isNewZone || zoneEl.style.display !== 'block') zoneEl.style.display = 'block';
        if (zoneEl.style.opacity !== '1') zoneEl.style.opacity = '1';
        return true;
    }

    function clearRailLines(linesEl) {
        if (!linesEl) return;
        const map = linesEl._tvRailMap;
        if (map && map.size > 0) {
            for (const rec of map.values()) {
                if (rec && rec.el && rec.el.parentNode === linesEl) linesEl.removeChild(rec.el);
            }
            map.clear();
        }
        linesEl._tvLastHtml = '';
    }

    function updateRailLines(iframeDoc, linesEl, rightSpecs, rightLanes, leftSpecs, leftLanes, opts) {
        if (!linesEl || !iframeDoc) return;
        const map = linesEl._tvRailMap || (linesEl._tvRailMap = new Map());
        const seen = new Set();
        const paneW = opts.paneW;
        const paneH = opts.paneH;
        const isolateTarget = opts.isolateTarget;
        const totalSpecs = opts.totalSpecs;
        const primaryT = opts.primaryT;
        const haloBg = opts.haloBg;

        const syncSide = (list, laneTotal, isLeftSide) => {
            for (let i = 0; i < list.length; i++) {
                const s = list[i];
                const rawTop = Math.round(s.minY);
                const rawBot = Math.round(s.maxY);
                if (rawBot < 0 || rawTop > paneH) continue;
                const stepPx = 9;
                const x = Math.round(isLeftSide
                    ? Math.max(4, Math.min(paneW - 8, (laneTotal <= 1 ? (s.leftEdges.length ? Math.min(...s.leftEdges) - 8 : 8) : (4 + (laneTotal - 1 - s.lane) * stepPx))))
                    : Math.min(paneW - 4, Math.max(20, (laneTotal <= 1 ? (s.rightEdges.length ? Math.max(...s.rightEdges) + 6 : paneW - 10) : (paneW - 5 - s.lane * stepPx)))));
                const top = Math.max(0, rawTop);
                const bot = Math.min(paneH, rawBot);
                const h = Math.max(2, bot - top);
                const op = (isolateTarget == null && totalSpecs > 1 && !s.isPrimary && primaryT != null) ? '0.86' : '1';
                const lineW = (s.isPrimary || totalSpecs === 1) ? '1.5px' : '1px';
                const key = `${isLeftSide ? 'L' : 'R'}:${s.ticket}`;
                seen.add(key);

                let rec = map.get(key);
                if (!rec) {
                    const el = iframeDoc.createElement('div');
                    el.style.cssText = 'position:absolute;left:0;top:0;width:2px;will-change:transform;';
                    const barEl = iframeDoc.createElement('div');
                    barEl.style.cssText = 'position:absolute;left:0;top:0;bottom:0;';
                    el.appendChild(barEl);
                    linesEl.appendChild(el);
                    rec = { el, barEl, dots: [], x: NaN, top: NaN, h: NaN, op: '', lineW: '', color: '' };
                    map.set(key, rec);
                }
                if (rec.x !== x || rec.top !== top) {
                    rec.x = x; rec.top = top;
                    rec.el.style.transform = `translate3d(${x}px,${top}px,0)`;
                }
                if (rec.h !== h) { rec.h = h; rec.el.style.height = `${h}px`; }
                if (rec.op !== op) { rec.op = op; rec.el.style.opacity = op; }
                if (rec.lineW !== lineW) { rec.lineW = lineW; rec.barEl.style.width = lineW; }
                if (rec.color !== s.sideColor) { rec.color = s.sideColor; rec.barEl.style.background = s.sideColor; }

                const visDots = [];
                for (let di = 0; di < s.dots.length; di++) {
                    const d = s.dots[di];
                    if (d.y >= -4 && d.y <= paneH + 4) visDots.push(d);
                }
                for (let di = 0; di < visDots.length; di++) {
                    const d = visDots[di];
                    const dy = Math.round(d.y - top);
                    const isEntry = Boolean(d.isEntry);
                    let dr = rec.dots[di];
                    if (!dr || dr.isEntry !== isEntry) {
                        if (dr && dr.el && dr.el.parentNode === rec.el) rec.el.removeChild(dr.el);
                        const dEl = iframeDoc.createElement('span');
                        dEl.setAttribute('data-marker', isEntry ? 'entry-dot' : 'target-diamond');
                        dEl.style.cssText = isEntry
                            ? 'position:absolute;left:0;top:0;width:6px;height:6px;border-radius:50%;'
                            : 'position:absolute;left:0;top:0;width:7px;height:7px;box-sizing:border-box;';
                        rec.el.appendChild(dEl);
                        dr = { el: dEl, isEntry, dy: NaN, bg: '', brd: '', sh: '' };
                        rec.dots[di] = dr;
                    }
                    if (dr.dy !== dy) {
                        dr.dy = dy;
                        dr.el.style.transform = isEntry
                            ? `translate3d(-2.5px,${dy - 3}px,0)`
                            : `translate3d(-3px,${dy - 3.5}px,0) rotate(45deg)`;
                    }
                    if (isEntry) {
                        const sh = `0 0 0 1px ${s.sideColor},0 0 0 2px ${haloBg}`;
                        if (dr.bg !== d.color) { dr.bg = d.color; dr.el.style.background = d.color; }
                        if (dr.sh !== sh) { dr.sh = sh; dr.el.style.boxShadow = sh; }
                    } else {
                        const brd = `1.5px solid ${d.color}`;
                        const sh = `0 0 0 1px ${haloBg}`;
                        if (dr.bg !== haloBg) { dr.bg = haloBg; dr.el.style.background = haloBg; }
                        if (dr.brd !== brd) { dr.brd = brd; dr.el.style.border = brd; }
                        if (dr.sh !== sh) { dr.sh = sh; dr.el.style.boxShadow = sh; }
                    }
                }
                while (rec.dots.length > visDots.length) {
                    const extra = rec.dots.pop();
                    if (extra && extra.el && extra.el.parentNode === rec.el) rec.el.removeChild(extra.el);
                }
            }
        };

        syncSide(rightSpecs, rightLanes, false);
        syncSide(leftSpecs, leftLanes, true);
        for (const [key, rec] of map) {
            if (!seen.has(key)) {
                if (rec && rec.el && rec.el.parentNode === linesEl) linesEl.removeChild(rec.el);
                map.delete(key);
            }
        }
    }

    function buildTightCorridorBounds(input) {
        const padX = 12;
        const padY = 8;
        const floatPad = 6;
        const adjMaxPx = 56;
        const paneW = input.paneW > 0 ? input.paneW : 820;
        const paneH = input.paneH > 0 ? input.paneH : 400;
        const isLeft = Boolean(input.isLeft);
        const clampBox = (b, px, py) => ({
            left: Math.max(2, Math.round(b.left - px)),
            right: Math.min(paneW - 2, Math.round(b.right + px)),
            top: Math.max(2, Math.round(b.top - py)),
            bottom: Math.min(paneH - 2, Math.round(b.bottom + py)),
        });
        const onPane = (b) => b && b.bottom >= -16 && b.top <= paneH + 16 && b.right >= -16 && b.left <= paneW + 16;
        const rawCards = Array.isArray(input.cardBoxes) ? input.cardBoxes.filter(onPane) : [];
        const cardBoxes = rawCards.map((b) => clampBox(b, padX, padY));
        const orig = onPane(input.origRect) ? clampBox(input.origRect, padX, padY) : null;
        const unionInputs = orig ? [...cardBoxes, orig] : cardBoxes;
        if (!unionInputs.length) return null;

        let uLeft = Math.min(...unionInputs.map((b) => b.left));
        let uRight = Math.max(...unionInputs.map((b) => b.right));
        let uTop = Math.min(...unionInputs.map((b) => b.top));
        let uBottom = Math.max(...unionInputs.map((b) => b.bottom));
        const safeRegions = [
            { left: uLeft, right: uRight, top: uTop, bottom: uBottom },
            ...cardBoxes,
        ];
        if (orig) safeRegions.push(orig);

        const anchor = input.anchorEntry || cardBoxes[0] || orig;
        const floats = Array.isArray(input.floats) ? input.floats : [];
        for (let i = 0; i < floats.length; i++) {
            const fr = floats[i];
            if (!fr || fr.rx < 0 || fr.lx > paneW || fr.by < 0 || fr.ty > paneH) continue;
            if (fr.id === 'tv-cluster-picker' && !input.clusterPickerMatchesTicket) continue;
            const fBox = {
                left: Math.max(2, Math.round(fr.lx - floatPad)),
                right: Math.min(paneW - 2, Math.round(fr.rx + floatPad)),
                top: Math.max(2, Math.round(fr.ty - floatPad)),
                bottom: Math.min(paneH - 2, Math.round(fr.by + floatPad)),
            };
            safeRegions.push(fBox);
            if (fr.id === 'tv-cluster-picker' && anchor) {
                safeRegions.push({
                    left: Math.max(2, Math.round(Math.min(fr.lx - 10, anchor.left - 10))),
                    right: Math.min(paneW - 2, Math.round(Math.max(fr.rx + 10, anchor.right + 10))),
                    top: Math.max(2, Math.round(Math.min(fr.ty - 8, anchor.top - 8))),
                    bottom: Math.min(paneH - 2, Math.round(Math.max(fr.by + 8, anchor.bottom + 8))),
                });
            } else {
                // Expand the visual zone only when the float sits adjacent to the order's cards (prevents edge-of-page stretching).
                const dx = Math.max(0, Math.max(uLeft - fBox.right, fBox.left - uRight));
                const dy = Math.max(0, Math.max(uTop - fBox.bottom, fBox.top - uBottom));
                if (dx <= adjMaxPx && dy <= adjMaxPx) {
                    uLeft = Math.min(uLeft, fBox.left);
                    uRight = Math.max(uRight, fBox.right);
                    uTop = Math.min(uTop, fBox.top);
                    uBottom = Math.max(uBottom, fBox.bottom);
                }
            }
        }
        safeRegions[0] = { left: uLeft, right: uRight, top: uTop, bottom: uBottom };
        return {
            corrLeft: uLeft,
            corrRight: uRight,
            corrTop: uTop,
            corrBottom: uBottom,
            safeRegions,
            paneW,
            paneH,
            isLeft,
            isExpanded: Boolean(input.isExpanded),
        };
    }

    globalScope.TVSafeHoverZone = {
        nowMs,
        createCache,
        getCachedIframe,
        computeRailZ,
        measureFloatingSafeRects,
        buildTightCorridorBounds,
        syncDockOverlap,
        hideRail,
        updateRailContainer,
        updateZoneElement,
        clearRailLines,
        updateRailLines,
    };
})(typeof window !== 'undefined' ? window : globalThis);
