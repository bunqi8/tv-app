import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFakeDoc() {
    const mkEl = (tag) => {
        const attrs = new Map();
        const styleObj = { display: '', opacity: '', visibility: '', pointerEvents: '', transition: '', transform: '', width: '', height: '' };
        let rawCss = '';
        Object.defineProperty(styleObj, 'cssText', {
            get: () => rawCss,
            set: (v) => {
                rawCss = String(v || '');
                const dm = rawCss.match(/(?:^|;)\s*display\s*:\s*([^;]+)/i);
                if (dm) styleObj.display = dm[1].trim();
                const om = rawCss.match(/(?:^|;)\s*opacity\s*:\s*([^;]+)/i);
                if (om) styleObj.opacity = om[1].trim();
            },
        });
        const el = {
            tagName: tag.toUpperCase(),
            id: '',
            textContent: '',
            isConnected: true,
            style: styleObj,
            children: [],
            parentNode: null,
            setAttribute(k, v) { attrs.set(k, String(v)); },
            getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
            removeAttribute(k) { attrs.delete(k); },
            appendChild(ch) { ch.parentNode = el; el.children.push(ch); return ch; },
            removeChild(ch) { el.children = el.children.filter((c) => c !== ch); ch.parentNode = null; },
            remove() { if (el.parentNode) el.parentNode.removeChild(el); },
            querySelector(sel) {
                const m = sel.match(/^\[data-c="([^"]+)"\]$/);
                if (m) return el.children.find((c) => c.getAttribute('data-c') === m[1]) || null;
                return null;
            },
            getBoundingClientRect() { return el._rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
        };
        return el;
    };
    const byId = new Map();
    const doc = {
        _byId: byId,
        defaultView: { getComputedStyle: () => ({ zIndex: '100', display: 'block', visibility: 'visible', pointerEvents: 'auto', opacity: '1' }) },
        createElement: mkEl,
        getElementById: (id) => byId.get(id) || null,
        querySelector: () => null,
        register(id, el) { el.id = id; byId.set(id, el); return el; },
    };
    return doc;
}

function loadSafeHoverZone(globalDoc) {
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Error, Promise, parseInt, isFinite,
        performance: { now: () => 1000 },
        document: globalDoc || makeFakeDoc(),
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const full = path.join(REPO, 'public/features/hover_price_scale/safe_hover_zone.js');
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: 'safe_hover_zone.js' });
    return ctx.TVSafeHoverZone;
}

test('hover_price_scale delegates bracket/safe-zone rendering to TVSafeHoverZone and resets restoring on override', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    const muBlock = src.match(/function markUserOverride\(ui\) \{[\s\S]*?\n    \}/);
    assert.ok(muBlock, 'markUserOverride found');
    assert.match(muBlock[0], /ui\._hoverScaleState\.restoring = false;/);

    const rStart = src.indexOf('function renderOrderGroupBrackets(');
    const rEnd = src.indexOf('function isCardHoveredForClose(');
    assert.ok(rStart > 0 && rEnd > rStart);
    const rBody = src.slice(rStart, rEnd);
    assert.match(rBody, /shz\.computeRailZ\(/);
    assert.match(rBody, /shz\.syncDockOverlap\(/);
    assert.match(rBody, /shz\.updateRailContainer\(/);
    assert.match(rBody, /shz\.updateZoneElement\(/);
    assert.match(rBody, /shz\.updateRailLines\(/);
    assert.match(rBody, /const hoverTicketForZone = \(ui\._hoveredOrderTicket != null\) \? ui\._hoveredOrderTicket : isolateTarget;/);
    assert.ok(rBody.indexOf('shz.syncDockOverlap(iframeDoc, zoneCfg') < rBody.indexOf('shz.updateRailContainer('), 'reads dock overlap before writing rail/zone');
    assert.match(rBody, /_needsBracketSync|shz\.hideRail/);
    assert.match(src, /_hoverScaleState\._needsBracketSync = false;/);

    const psz = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/price_scale_zoom.js'), 'utf8');
    assert.match(psz, /if \(state\._needsBracketSync\) ui\._renderOrderGroupBracket/);
    assert.match(psz, /const nextLocalY = clientY - cvRect\.top;/);
    assert.doesNotMatch(psz, /if \(ui\._hoverScaleState && ui\._hoverScaleState\.userModifiedScale\) return;/);

    const tui = fs.readFileSync(path.join(REPO, 'public/trade_ui.js'), 'utf8');
    const dmStart = tui.indexOf('_onPosLineDragMove(e, iframeDoc) {');
    const dmEnd = tui.indexOf('_onPosLineDragEnd(e, iframeDoc) {');
    const deEnd = tui.indexOf('if (!session) return;', dmEnd);
    assert.ok(dmStart > 0 && dmEnd > dmStart && deEnd > dmEnd);
    assert.match(tui.slice(dmStart, dmEnd), /syncDragPriceRange\(this, curPos\.ticket, rounded, e\.clientY, curLineObj \|\| null\)/);
    assert.match(tui.slice(dmEnd, deEnd), /stopDragPriceRange\(this\)/);

    assert.match(src, /const dwellMs = curTicketStr !== '' \? 0 : 20;/);
    assert.match(src, /const exitGraceMs = \(ui\._hoverScaleState && ui\._hoverScaleState\.isExpanded\) \? 180 : 120;/);

    const domSrc = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');
    assert.match(domSrc, /const ov = doc\.getElementById\('overlap-manager-root'\); if \(!ov\) return;/);
    assert.match(domSrc, /if \(!clampRaf && doc\.getElementById\('overlap-manager-root'\)\) clampRaf = requestAnimationFrame/);
});

test('TVSafeHoverZone caches railZ, skips unchanged dock writes, uses translate3d, and reuses rail nodes', () => {
    const globalDoc = makeFakeDoc();
    const idoc = makeFakeDoc();
    const shz = loadSafeHoverZone(globalDoc);
    const cache = shz.createCache();

    // 1. Empty ovRoot fast-path skips querySelectorAll / getComputedStyle
    let ovQueried = 0;
    const emptyOv = { childElementCount: 0, querySelectorAll() { ovQueried++; return []; } };
    assert.equal(shz.computeRailZ(idoc, emptyOv, cache, 100), 8);
    assert.equal(ovQueried, 0);

    // Non-empty ovRoot caches within TTL
    const busyOv = { childElementCount: 1, querySelectorAll() { ovQueried++; return []; } };
    assert.equal(shz.computeRailZ(idoc, busyOv, cache, 200), 8);
    assert.equal(shz.computeRailZ(idoc, busyOv, cache, 250), 8);
    assert.equal(ovQueried, 1);

    // 2. hideRail clears _tvLastCss; updateRailContainer restores display:block even on same rect or external hide
    const rail = idoc.createElement('div');
    shz.updateRailContainer(rail, { top: 10, left: 20, width: 800, height: 500 }, 8);
    assert.equal(rail.style.display, 'block');
    shz.hideRail(rail);
    assert.equal(rail.style.display, 'none');
    assert.equal(rail._tvLastCss, '');
    shz.updateRailContainer(rail, { top: 10, left: 20, width: 800, height: 500 }, 8);
    assert.equal(rail.style.display, 'block');
    rail.style.display = 'none';
    shz.updateRailContainer(rail, { top: 10, left: 20, width: 800, height: 500 }, 8);
    assert.equal(rail.style.display, 'block');

    // 3. updateZoneElement uses translate3d and updates/removes [data-c="lbl"] on chipPos flip
    const zone = idoc.createElement('div');
    const cfgBase = {
        ticket: '101', bx: 50, by: 100, bw: 120, bh: 40,
        brdCol: 'rgba(41,98,255,0.36)', tickCol: 'rgba(41,98,255,0.68)',
        bgCol: 'rgba(41,98,255,0.02)', chipBg: 'rgba(255,255,255,0.94)',
        chipPos: 'bottom:-16px;right:8px;',
    };
    shz.updateZoneElement(idoc, zone, cfgBase);
    assert.match(zone.style.cssText, /translate3d\(50px,100px,0\)/);
    assert.equal(zone.style.opacity, '1', 'appears instantaneously without fade/rAF delay');
    assert.match(zone.querySelector('[data-c="lbl"]').style.cssText, /bottom:-16px;/);
    shz.updateZoneElement(idoc, zone, { ...cfgBase, by: 420, chipPos: 'top:-16px;right:8px;' });
    assert.equal(zone.style.transform, 'translate3d(50px,420px,0)');
    assert.match(zone.querySelector('[data-c="lbl"]').style.cssText, /top:-16px;/);
    shz.updateZoneElement(idoc, zone, { ...cfgBase, by: 420, chipPos: '' });
    assert.equal(zone.querySelector('[data-c="lbl"]'), null);

    // 4. syncDockOverlap skips redundant style writes when hideDock state is unchanged
    const dock = idoc.createElement('div');
    dock._rect = { left: 40, top: 90, right: 180, bottom: 150, width: 140, height: 60 };
    let opWrites = 0;
    let opVal = '';
    Object.defineProperty(dock.style, 'opacity', { get: () => opVal, set: (v) => { opWrites++; opVal = v; } });
    idoc.register('tv-native-onchart-trade-widget', dock);
    shz.syncDockOverlap(idoc, cfgBase, { left: 0, top: 0, width: 800, height: 500 }, cache, 100);
    assert.equal(opWrites, 1);
    assert.equal(opVal, '0');
    shz.syncDockOverlap(idoc, { ...cfgBase, by: 102 }, { left: 0, top: 0, width: 800, height: 500 }, cache, 120);
    assert.equal(opWrites, 1, 'no redundant dock style writes');
    shz.syncDockOverlap(idoc, null, null, cache, 200);
    assert.equal(opWrites, 2);
    assert.equal(opVal, '1');

    // 4b. Left-side zone hides overlapping indicator legend row (via tight Range rect) and toggler; right-side zone does NOT
    const legRow = idoc.createElement('div');
    legRow._rect = { left: 60, top: 166, right: 1784, bottom: 190, width: 1724, height: 24 };
    legRow._textRect = { left: 60, top: 166, right: 320, bottom: 190, width: 260, height: 24 };
    const togEl = idoc.createElement('div');
    togEl._rect = { left: 60, top: 334, right: 107, bottom: 361, width: 47, height: 27 };
    const swWrap = { childElementCount: 1, querySelectorAll: (sel) => (sel.includes('sources-') ? [legRow] : []) };
    idoc.createRange = () => {
        let tgt = null;
        return { selectNodeContents: (el) => { tgt = el; }, getBoundingClientRect: () => tgt._textRect || tgt._rect };
    };
    idoc.querySelector = (sel) => {
        if (sel.includes('legend-toggler-wrapper')) return togEl;
        if (sel.includes('legend-sources-wrapper')) return swWrap;
        return null;
    };
    const cLeg = shz.createCache();
    shz.syncDockOverlap(idoc, { bx: 1450, by: 100, bw: 260, bh: 300 }, { left: 0, top: 0, width: 1728, height: 826 }, cLeg, 100);
    assert.notEqual(legRow.style.opacity, '0', 'right-side zone must not hide left-side indicator row');
    shz.syncDockOverlap(idoc, { bx: 10, by: 100, bw: 400, bh: 300 }, { left: 0, top: 0, width: 1728, height: 826 }, cLeg, 120);
    assert.equal(legRow.style.opacity, '0', 'left-side zone hides overlapping indicator row');
    assert.equal(togEl.style.opacity, '0', 'left-side zone hides overlapping legend chevron');
    shz.syncDockOverlap(idoc, null, null, cLeg, 160);
    assert.equal(legRow.style.opacity, '1', 'restores indicator row on unhover');
    assert.equal(togEl.style.opacity, '1', 'restores legend chevron on unhover');

    // 5. updateRailLines reuses DOM nodes across frames (no innerHTML churn)
    const lines = idoc.createElement('div');
    const opts = { paneW: 800, paneH: 500, isolateTarget: null, totalSpecs: 1, primaryT: '101', haloBg: '#fff' };
    const mkSpec = (y0, y1) => [{
        ticket: '101', lane: 0, isPrimary: true, sideColor: '#2962ff', minY: y0, maxY: y1,
        rightEdges: [760], leftEdges: [600],
        dots: [{ y: y0, color: '#2962ff', isEntry: true }, { y: y1, color: '#089981', isEntry: false }],
    }];
    shz.updateRailLines(idoc, lines, mkSpec(100, 200), 1, [], 0, opts);
    assert.equal(lines.children.length, 1);
    const firstNode = lines.children[0];
    shz.updateRailLines(idoc, lines, mkSpec(120, 240), 1, [], 0, opts);
    assert.equal(lines.children[0], firstNode, 'reuses rail DOM node in place');
    assert.equal(firstNode.style.transform, 'translate3d(766px,120px,0)');
    assert.equal(firstNode.style.height, '120px');
});

test('buildTightCorridorBounds unifies full on-pane TP/Entry/SL while blocking offscreen and far-float edge bleed', () => {
    const shz = loadSafeHoverZone(makeFakeDoc());
    const inAny = (b, x, y) => b.safeRegions.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);

    // 1. Unified on-pane Entry + TP + SL stay in ONE zone; offscreen TP (-900) and far float (x=400) do NOT stretch to page edge
    const full = shz.buildTightCorridorBounds({
        cardBoxes: [
            { left: 1450, right: 1710, top: 620, bottom: 644, isEntry: true, isActive: true },
            { left: 1520, right: 1710, top: 100, bottom: 122, isEntry: false, isActive: false },
            { left: 1520, right: 1710, top: 700, bottom: 722, isEntry: false, isActive: false },
            { left: 1520, right: 1710, top: -900, bottom: -878, isEntry: false, isActive: false }, // offscreen ignored
        ],
        floats: [
            { id: 'tv-target-confirm-bar', lx: 1320, rx: 1435, ty: 615, by: 648 }, // adjacent -> included in zone
            { id: 'tv-line-hover-projection', lx: 400, rx: 520, ty: 600, by: 624 }, // far -> clickable, doesn't stretch zone
            { id: 'tv-cluster-picker', lx: 1100, rx: 1320, ty: 300, by: 450 }, // wrong ticket ignored
        ],
        paneW: 1728, paneH: 826, isLeft: false, isExpanded: false,
        clusterPickerMatchesTicket: false,
    });
    assert.deepEqual({ l: full.corrLeft, t: full.corrTop, b: full.corrBottom }, { l: 1314, t: 92, b: 730 });
    assert.equal(inAny(full, 1550, 380), true, 'unified Entry+TP+SL safe zone remains continuous');
    assert.equal(inAny(full, 1380, 630), true, 'adjacent TP/delete confirm bar stays inside zone');
    assert.equal(inAny(full, 460, 610), true, 'far projection float stays clickable');
    assert.equal(inAny(full, 800, 610), false, 'no giant rectangle stretch to page edge');
    assert.equal(inAny(full, 1200, 350), false, 'unowned cluster picker excluded');

    // 2. Owned cluster picker bridges cleanly into anchor entry
    const stacked = shz.buildTightCorridorBounds({
        cardBoxes: [
            { left: 1480, right: 1710, top: 400, bottom: 422, isEntry: true, isActive: true },
            { left: 1500, right: 1710, top: 440, bottom: 462, isEntry: false, isActive: false },
        ],
        floats: [{ id: 'tv-cluster-picker', lx: 1200, rx: 1440, ty: 380, by: 480 }],
        paneW: 1728, paneH: 826, isLeft: false, isExpanded: false,
        clusterPickerMatchesTicket: true,
    });
    assert.deepEqual({ t: stacked.corrTop, b: stacked.corrBottom }, { t: 392, b: 470 });
    assert.equal(inAny(stacked, 1300, 420), true, 'owned cluster picker included');
    assert.equal(inAny(stacked, 1460, 420), true, 'bridge between owned cluster picker and entry included');
});
