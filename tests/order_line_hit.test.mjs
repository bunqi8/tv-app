import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadOrderLineHit(extraGlobals = {}) {
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date,
        ...extraGlobals
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const src = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/order_line_hit.js'), 'utf8');
    vm.runInContext(src, ctx, { filename: 'order_line_hit.js' });
    return ctx.TVOrderLineHit;
}

function makeLine(id, y, cache = null, opts = {}) {
    return {
        _id: id,
        _tvGroupOpacity: opts.opacity ?? 1,
        _m: { y, cache, pane: opts.pane ?? 'main' }
    };
}

function makeUi(posList, allGroups, opts = {}) {
    const metricsMap = new Map();
    for (const [ticket, g] of allGroups) {
        for (const k of ['posLine', 'line', 'tpLine', 'slLine', 'dynSlLine']) {
            if (g[k]) metricsMap.set(g[k], g[k]._m);
        }
    }
    const nativeLines = new Map(posList.map((g) => [String(g.pos.ticket), g]));
    return {
        nativeLines,
        _hoveredOrderTicket: opts.hoveredTicket ?? null,
        _focusedOrderTicket: opts.focusedTicket ?? null,
        _hoveredLineAdapter: opts.hoveredAdapter ?? null,
        _getLineCanvasHitMetrics: (ad) => metricsMap.get(ad) || null,
        _getAllChartGroupEntries: () => allGroups,
        _isPointInCardActionButtons: (c, lx) => Boolean(c && Number.isFinite(c._actLeft) && lx >= c._actLeft)
    };
}

test('isOrderInteractionBlockedByTool honors clean mode and pointer drawing-tool guard', () => {
    let clean = false;
    let drawBlock = false;
    let seenEv = null;
    const hit = loadOrderLineHit({
        TVDraftOrderModes: {
            isCleanChartMode: () => clean,
            isPointerBlockedByDrawingTool: (ev) => { seenEv = ev; return drawBlock; }
        }
    });
    const ev = { clientX: 10, clientY: 20 };
    assert.equal(hit.isOrderInteractionBlockedByTool(ev), false);
    assert.equal(seenEv, ev);

    clean = true;
    assert.equal(hit.isOrderInteractionBlockedByTool(ev), true);

    clean = false;
    drawBlock = true;
    assert.equal(hit.isOrderInteractionBlockedByTool(ev), true);
});

test('PASSIVE_LINE_TOOLS in draft_order_modes.js includes arrow_cursor', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');
    const match = src.match(/const\s+PASSIVE_LINE_TOOLS\s*=\s*new\s+Set\(\[([^\]]+)\]\)/);
    assert.ok(match, 'PASSIVE_LINE_TOOLS found');
    assert.ok(match[1].includes("'arrow_cursor'"), 'arrow_cursor must be treated as passive cursor');
});

test('classifyBareLineDragIntent distinguishes wait, vertical TP/SL drag, and horizontal pan', () => {
    const hit = loadOrderLineHit();
    assert.equal(hit.classifyBareLineDragIntent(0, 0), 'wait');
    assert.equal(hit.classifyBareLineDragIntent(4, 3), 'wait');
    assert.equal(hit.classifyBareLineDragIntent(0, 6), 'drag');
    assert.equal(hit.classifyBareLineDragIntent(4, -6), 'drag');
    assert.equal(hit.classifyBareLineDragIntent(6, 0), 'pan');
    assert.equal(hit.classifyBareLineDragIntent(-8, 3), 'pan');
    assert.equal(hit.classifyBareLineDragIntent(6, 6), 'wait');
    assert.equal(hit.classifyBareLineDragIntent(12, 12), 'drag');
    assert.equal(hit.classifyBareLineDragIntent(13, 12), 'pan');
});

test('resolvePosLineDragHitDetail uses closest-line priority instead of blanket null', () => {
    const hit = loadOrderLineHit();

    const posA = { pos: { ticket: '101' }, posLine: makeLine('p101', 100, { left: 300, right: 420, top: 89, bottom: 111 }) };
    posA.slLine = makeLine('s101', 104, { left: 300, right: 420, top: 93, bottom: 115 });
    const ui = makeUi([posA], [['101', posA]]);

    // Direct hit on posLine at y=100.5 (0.5px from posLine vs 3.5px from slLine) -> wins!
    const nearPos = hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 120, 100.5);
    assert.ok(nearPos);
    assert.equal(nearPos.data, posA);
    assert.equal(nearPos.isBareLine, true);

    // Closer to slLine at y=103 (1px from slLine vs 3px from posLine) -> yields to TV slLine
    assert.equal(hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 120, 103), null);

    // Exact tie at y=102 (2px each) -> safe default yields to existing target slLine
    assert.equal(hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 120, 102), null);

    // Inside slLine pill -> yields to TV even if bare posLine y is closer
    assert.equal(hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 340, 100), null);

    // Explicitly hovered posLine pill on top -> wins even when slLine pill overlaps
    const uiHovPos = makeUi([posA], [['101', posA]], { hoveredAdapter: posA.posLine });
    const hovPosRes = hit.resolvePosLineDragHitDetail(uiHovPos, [posA], 'main', 340, 100);
    assert.ok(hovPosRes);
    assert.equal(hovPosRes.isBareLine, false);

    // Inside posLine pill (not action button) -> immediate non-bare pill drag
    posA.slLine._m.cache = { left: 300, right: 420, top: 150, bottom: 172 };
    const pillHit = hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 340, 100);
    assert.ok(pillHit);
    assert.equal(pillHit.isBareLine, false);

    // Action button inside posLine pill -> ignored
    posA.posLine._m.cache._actLeft = 395;
    assert.equal(hit.resolvePosLineDragHitDetail(ui, [posA], 'main', 405, 100), null);
});

test('resolvePosLineDragHitDetail respects hovered target pill on top and pane isolation', () => {
    const hit = loadOrderLineHit();

    const posA = { pos: { ticket: '1' }, posLine: makeLine('p1', 100, { left: 300, right: 420, top: 89, bottom: 111 }, { pane: 'main' }) };
    posA.tpLine = makeLine('t1', 101, { left: 300, right: 420, top: 90, bottom: 112 }, { pane: 'main' });
    const uiHov = makeUi([posA], [['1', posA]], { hoveredAdapter: posA.tpLine });
    assert.equal(hit.resolvePosLineDragHitDetail(uiHov, [posA], 'main', 340, 100), null);

    // Sub-pane click must never match main pane line
    assert.equal(hit.resolvePosLineDragHitDetail(uiHov, [posA], 'subpane', 120, 100), null);

    // Focused position wins near-tie (<= 1px) over unfocused position
    const p1 = { pos: { ticket: 'A' }, posLine: makeLine('pA', 100) };
    const p2 = { pos: { ticket: 'B' }, posLine: makeLine('pB', 101) };
    const uiFocus = makeUi([p1, p2], [['A', p1], ['B', p2]], { focusedTicket: 'B' });
    const res = hit.resolvePosLineDragHitDetail(uiFocus, [p1, p2], 'main', 120, 100.3);
    assert.ok(res);
    assert.equal(res.data, p2);
});

test('replayBareLinePanToCanvas dispatches mousedown then mousemove from canvas window', () => {
    const hit = loadOrderLineHit();
    const events = [];
    class FakeMouseEvent {
        constructor(type, init) {
            this.type = type;
            Object.assign(this, init);
        }
    }
    const canvas = {
        isConnected: true,
        ownerDocument: { defaultView: { MouseEvent: FakeMouseEvent } },
        dispatchEvent: (ev) => { events.push(ev); return true; }
    };
    const ok = hit.replayBareLinePanToCanvas(canvas, { clientX: 50, clientY: 100, screenX: 50, screenY: 100 }, { clientX: 58, clientY: 101, screenX: 58, screenY: 101 });
    assert.equal(ok, true);
    assert.equal(events.length, 2);
    assert.equal(events[0].type, 'mousedown');
    assert.equal(events[0].clientX, 50);
    assert.equal(events[0].buttons, 1);
    assert.equal(events[1].type, 'mousemove');
    assert.equal(events[1].clientX, 58);
});

test('pickTouchBareLineCandidate enforces independent pinned/unpinned tolerances without bleed', () => {
    const hit = loadOrderLineHit();
    const items = [
        { ticket: 'pinned', m: { y: 100 } },
        { ticket: 'unpinned', m: { y: 101 } }
    ];
    // At y=116: pinned is 16px away (<= 18 ok), unpinned is 15px away (> 12 rejected — no bleed!)
    const picked = hit.pickTouchBareLineCandidate(items, 116, (t) => t === 'pinned');
    assert.ok(picked);
    assert.equal(picked.ticket, 'pinned');
    assert.equal(picked.immediate, true);

    // At y=113: unpinned is 12px away (<= 12 ok), pinned is 13px away (<= 18 ok, within 2px bias -> pinned wins)
    const tied = hit.pickTouchBareLineCandidate(items, 113, (t) => t === 'pinned');
    assert.ok(tied);
    assert.equal(tied.ticket, 'pinned');

    // At y=119: unpinned is 18px away, pinned is 19px away -> both out of range
    assert.equal(hit.pickTouchBareLineCandidate(items, 119, (t) => t === 'pinned'), null);
});

test('startPosLineDrag blocks during drawing tool and checkBareLineMoveIntent replays horizontal pan cleanly', () => {
    let blocked = true;
    const dispatched = [];
    let stopped = 0;
    let immStopped = 0;
    class FakeMouseEvent {
        constructor(type, init) {
            this.type = type;
            Object.assign(this, init);
        }
    }
    const hit = loadOrderLineHit({
        TVDraftOrderModes: {
            isCleanChartMode: () => blocked,
            isPointerBlockedByDrawingTool: () => false
        }
    });
    const posA = { pos: { ticket: '7', tp: 0, sl: 0 }, posLine: makeLine('p7', 100, { left: 300, right: 420, top: 89, bottom: 111 }) };
    const ui = makeUi([posA], [['7', posA]]);
    const canvas = {
        tagName: 'CANVAS',
        isConnected: true,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
        ownerDocument: { defaultView: { MouseEvent: FakeMouseEvent } },
        dispatchEvent: (ev) => { dispatched.push(ev); return true; }
    };
    const mkDown = (x, y) => ({
        button: 0, target: canvas, clientX: x, clientY: y, screenX: x, screenY: y,
        stopPropagation: () => { stopped++; },
        stopImmediatePropagation: () => { immStopped++; }
    });

    // Blocked while Measure / clean mode is active
    assert.equal(hit.startPosLineDrag(ui, mkDown(120, 100), {}), false);
    assert.equal(stopped, 0);
    assert.equal(ui._posDragSession, undefined);

    // Unblocked bare-line hit starts session with downSnap
    blocked = false;
    assert.equal(hit.startPosLineDrag(ui, mkDown(120, 100), {}), true);
    assert.equal(stopped, 1);
    assert.equal(immStopped, 1);
    assert.equal(ui._posDragSession.isBareLine, true);

    // Horizontal move hands off to chart pan and resets guard flag
    const intent = hit.checkBareLineMoveIntent(ui, ui._posDragSession, { buttons: 1, clientX: 132, clientY: 101, screenX: 132, screenY: 101 });
    assert.equal(intent, 'pan');
    assert.equal(ui._posDragSession, null);
    assert.equal(ui._tvReplayingBareLinePan, false);
    assert.deepEqual(dispatched.map((e) => e.type), ['mousedown', 'mousemove']);

    // Released button cancels without replaying
    assert.equal(hit.startPosLineDrag(ui, mkDown(120, 100), {}), true);
    assert.equal(hit.checkBareLineMoveIntent(ui, ui._posDragSession, { buttons: 0, clientX: 132, clientY: 100 }), 'cancel');
    assert.equal(ui._posDragSession, null);
    assert.equal(dispatched.length, 2);
});

test('resolveOrderCardCleanMode dims read-only on desktop and hides on mobile or hidden peer', () => {
    const hit = loadOrderLineHit();
    const norm = (o) => ({ ...o });
    // Hidden peer always hides regardless of clean state
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: false }, { groupOpacity: 0, isMobile: false })), { mode: 'hide', alpha: 0, interactive: false });
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: false }, { groupOpacity: 0.005, isMobile: false })), { mode: 'hide', alpha: 0, interactive: false });
    // Inactive clean mode stays normal & interactive
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode(null, { isMobile: false })), { mode: 'normal', alpha: 1, interactive: true });
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: false }, { isMobile: true })), { mode: 'normal', alpha: 1, interactive: true });
    // Mobile active clean mode hides completely
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: true, toolActive: true }, { isMobile: true })), { mode: 'hide', alpha: 0, interactive: false });
    // Desktop tool active dims to 0.50 read-only; placing/editing/crosshair dims to 0.30 read-only
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: true, toolActive: true }, { isMobile: false })), { mode: 'dim', alpha: 0.50, interactive: false });
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: true, toolPlacing: true }, { isMobile: false })), { mode: 'dim', alpha: 0.30, interactive: false });
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: true, toolEditing: true }, { isMobile: false })), { mode: 'dim', alpha: 0.30, interactive: false });
    assert.deepEqual(norm(hit.resolveOrderCardCleanMode({ active: true, crosshairHold: true }, { isMobile: false })), { mode: 'dim', alpha: 0.30, interactive: false });
});

test('resolveCardCleanStateForDraw and parkCardCacheOffscreen handle viewport, coarse pointer, and cache parking', () => {
    const hit = loadOrderLineHit();
    const norm = (o) => ({ ...o });
    const dm = { getCleanChartState: () => ({ active: true, toolActive: true }) };
    assert.deepEqual(
        norm(hit.resolveCardCleanStateForDraw({ _tvGroupOpacity: 1 }, dm, { innerWidth: 1440, matchMedia: () => ({ matches: false }) })),
        { mode: 'dim', alpha: 0.50, interactive: false }
    );
    assert.deepEqual(
        norm(hit.resolveCardCleanStateForDraw({ _tvGroupOpacity: 1 }, dm, { innerWidth: 720, matchMedia: () => ({ matches: false }) })),
        { mode: 'hide', alpha: 0, interactive: false }
    );
    assert.deepEqual(
        norm(hit.resolveCardCleanStateForDraw({ _tvGroupOpacity: 1 }, dm, { innerWidth: 1440, matchMedia: () => ({ matches: true }) })),
        { mode: 'hide', alpha: 0, interactive: false }
    );
    // Fallback when getCleanChartState is absent
    assert.deepEqual(
        norm(hit.resolveCardCleanStateForDraw({ _tvGroupOpacity: 1 }, { isCleanChartMode: () => true }, { innerWidth: 1280 })),
        { mode: 'dim', alpha: 0.50, interactive: false }
    );

    const cache = { left: 10, right: 90, top: 20, bottom: 44, _uiChipHits: [{ x1: 1 }], _tvTargetLeft: 5 };
    hit.parkCardCacheOffscreen(cache, 800);
    assert.equal(cache.left, 900);
    assert.equal(cache.right, 900);
    assert.equal(cache.top, -100);
    assert.equal(cache._uiCloseLeft, null);
    assert.equal(cache._uiRevLeft, null);
    assert.equal(cache._uiChipHits.length, 0);
    assert.equal(cache._tvTargetLeft, null);
});

test('draft_order_modes CSS dims on desktop, hides on mobile, and syncSelectedTool ignores bare hoveredSource', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');
    // Desktop iframe dims #tv-native-onchart-trade-widget instead of hiding
    assert.match(src, /@media \(min-width: 721px\) and \(pointer: fine\)[\s\S]*?#tv-native-onchart-trade-widget[\s\S]*?opacity:\s*0\.55\s*!important;[\s\S]*?pointer-events:\s*none\s*!important;/);
    // Mobile iframe hides #tv-native-onchart-trade-widget
    assert.match(src, /@media \(max-width: 720px\), \(pointer: coarse\)[\s\S]*?#tv-native-onchart-trade-widget[\s\S]*?opacity:\s*0\s*!important;[\s\S]*?visibility:\s*hidden\s*!important;/);
    // Parent CSS dims #tv-universal-orders-pill on desktop and hides on mobile
    assert.match(src, /body\.tv-tool-clean-lock #tv-universal-orders-pill\s*\{[\s\S]*?opacity:\s*0\.5\s*!important;[\s\S]*?pointer-events:\s*none\s*!important;/);
    assert.match(src, /@media \(max-width: 720px\), \(pointer: coarse\)[\s\S]*?body\.tv-tool-clean-lock #tv-universal-orders-pill\s*\{[\s\S]*?opacity:\s*0\s*!important;[\s\S]*?visibility:\s*hidden\s*!important;/);
    // getCleanChartState exported
    assert.match(src, /window\.TVDraftOrderModes\.getCleanChartState\s*=\s*\(\)\s*=>/);
    // syncSelectedTool no longer sets nextEditing from bare hoveredSource() and gates handle dot on pointerDownInChart
    const syncBlock = src.match(/const syncSelectedTool = [\s\S]*?\n        \};/);
    assert.ok(syncBlock, 'syncSelectedTool block found');
    assert.equal(syncBlock[0].includes('hoveredSource'), false, 'syncSelectedTool must not blink pills on hoveredSource');
    assert.match(syncBlock[0], /state\.pointerDownInChart\s*&&\s*isPointNearSelectedDrawingHandle/);
});

test('universal_pill only hides during clean mode on mobile or touch layout', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/universal_pill.js'), 'utf8');
    assert.match(src, /cleanToolActive\s*&&\s*\(m\.isMobileLayout\s*\|\|\s*m\.isTouchMode\)/);
});

test('resolveExecArrowAlpha dims execution arrows by device and tool state without fully hiding', () => {
    const hit = loadOrderLineHit();
    assert.equal(hit.resolveExecArrowAlpha(null, { isMobile: false }), 1);
    assert.equal(hit.resolveExecArrowAlpha({ active: false }, { isMobile: true }), 1);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, toolActive: true }, { isMobile: false }), 0.60);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, toolPlacing: true }, { isMobile: false }), 0.35);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, toolEditing: true }, { isMobile: false }), 0.35);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, crosshairHold: true }, { isMobile: false }), 0.35);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, toolActive: true }, { isMobile: true }), 0.40);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, toolPlacing: true }, { isMobile: true }), 0.20);
    assert.equal(hit.resolveExecArrowAlpha({ active: true, crosshairHold: true }, { isMobile: true }), 0.20);

    const dm = { getCleanChartState: () => ({ active: true, toolActive: true }) };
    assert.equal(hit.resolveExecArrowAlphaForDraw(dm, { innerWidth: 1440, matchMedia: () => ({ matches: false }) }), 0.60);
    assert.equal(hit.resolveExecArrowAlphaForDraw(dm, { innerWidth: 390, matchMedia: () => ({ matches: false }) }), 0.40);
    assert.equal(hit.resolveExecArrowAlphaForDraw(dm, { innerWidth: 1440, matchMedia: () => ({ matches: true }) }), 0.40);
});

test('isPassiveHoverBlockedByTool forwards passiveHover and findBarePosLineHitAtPoint honors bareTolPx hysteresis', () => {
    let seenOpts = null;
    const hit = loadOrderLineHit({
        TVDraftOrderModes: {
            isCleanChartMode: () => false,
            isPointerBlockedByDrawingTool: (opts) => { seenOpts = opts; return false; }
        }
    });
    assert.equal(hit.isPassiveHoverBlockedByTool({ clientX: 50, clientY: 80 }), false);
    assert.equal(seenOpts.passiveHover, true);
    assert.equal(seenOpts.clientX, 50);

    const posA = { pos: { ticket: '1' }, posLine: makeLine('p1', 100) };
    const ui = makeUi([posA], [['1', posA]]);
    // At 5.5px: misses default 4.5px enter tol, stays hit under 6.5px exit hysteresis
    assert.equal(hit.findBarePosLineHitAtPoint(ui, null, 120, 105.5), null);
    assert.ok(hit.findBarePosLineHitAtPoint(ui, null, 120, 105.5, { bareTolPx: 6.5 }));

    // draft_order_modes honors passiveHover to avoid flicker on hoveredSource
    const dmSrc = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');
    assert.match(dmSrc, /!passive\s*&&\s*isUserDrawingSource\(model\.hoveredSource/);
    assert.match(dmSrc, /!passive\s*&&\s*isPointNearSelectedDrawingHandle/);

    // _computeExecCandleRenderData must not short-circuit on isCleanChartMode (dimming happens in draw)
    const hpsSrc = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    const compBlock = hpsSrc.match(/function _computeExecCandleRenderData\([\s\S]*?const legs = _collectExecFillLegs/);
    assert.ok(compBlock, '_computeExecCandleRenderData header found');
    assert.equal(compBlock[0].includes('isCleanChartMode'), false, '_computeExecCandleRenderData must not hide arrows during tool mode');
    assert.equal(hpsSrc.includes("d.isPointerBlockedByDrawingTool()"), false, '_getLineCanvasHitMetrics wrapper must not call zero-arg isPointerBlockedByDrawingTool()');

    // study_draw canvas_renderer must only clear pointer cursor it owns (never stomp order-line ns-resize)
    const sdSrc = fs.readFileSync(path.join(REPO, 'public/features/study_draw/canvas_renderer.js'), 'utf8');
    assert.match(sdSrc, /cv\._tvSdCursorOwned\s*=\s*true/);
    assert.equal(sdSrc.includes("var wantCur = nextGrp ? 'pointer' : ''"), false);
});

test('floating drawing toolbar is protected from pointerdown hook, title mutations, and quick rail overlap', () => {
    const dmSrc = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');
    assert.match(dmSrc, /closest\?\.\('\.tv-floating-toolbar, \[data-name="drawing-toolbar"\], #overlap-manager-root'\)\) return; state\.pointerDownInChart = isChartPaneTouchTarget/);
    assert.match(dmSrc, /doc !== document && e\.target\?\.closest\?\.\('\.tv-floating-toolbar, \[data-name="drawing-toolbar"\], #overlap-manager-root'\)\) return;/);
    const qrSrc = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/crosshair_quick_rail.js'), 'utf8');
    assert.match(qrSrc, /\.tv-floating-toolbar:not\(\.i-hidden\):not\(\.i-closed\)/);
});
