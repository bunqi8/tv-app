import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QR_SRC = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/crosshair_quick_rail.js'), 'utf8');

function createHarness(opts = {}) {
    const els = new Map();
    const makeEl = (tag) => {
        const attrs = {};
        const el = {
            tagName: String(tag || 'DIV').toUpperCase(),
            id: '',
            innerHTML: '',
            textContent: '',
            style: { display: '' },
            classList: { contains: () => false },
            setAttribute: (k, v) => { attrs[k] = String(v); if (k === 'id') els.set(String(v), el); },
            hasAttribute: (k) => k in attrs,
            removeAttribute: (k) => { delete attrs[k]; },
            getAttribute: (k) => attrs[k] ?? null,
            querySelector: (sel) => (sel === '.tv-cqr-px' ? makeEl('span') : null),
            querySelectorAll: () => [],
            matches: () => false
        };
        return el;
    };
    const doc = {
        body: { appendChild: (el) => { if (el.id) els.set(el.id, el); return el; } },
        createElement: (tag) => makeEl(tag),
        getElementById: (id) => els.get(id) || null,
        querySelector: () => null
    };
    const paneState = { id: 'main' };
    const cs = Object.assign({
        visible: true,
        areLinesVisible: true,
        pane: paneState,
        x: 320,
        y: 200,
        price: 3750,
        linesShouldBeHidden: () => false,
        selectPointMode: () => ({ value: () => null }),
        lockedPane: () => null
    }, opts.cs || {});
    const pw = Object.assign({
        state: () => paneState,
        trackingModeEnabled: () => Boolean(opts.trackingActive)
    }, opts.pw || {});
    const cw = { model: () => ({ crosshairSource: () => cs }), paneWidgets: () => [pw] };
    const ch = { _chartWidget: cw, model: () => ({ model: () => ({ crosshairSource: () => cs }) }) };
    const dispatched = [];
    const cv = {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 }),
        ownerDocument: { defaultView: { MouseEvent: function (t, init) { return { type: t, ...init }; } } },
        dispatchEvent: (ev) => { dispatched.push(ev); return true; }
    };
    const win = {
        innerWidth: opts.vw || 1280,
        innerHeight: opts.vh || 800,
        TVDraftOrderModes: opts.draftModes || { isCleanChartMode: () => false, isDrawingToolCleanMode: () => false }
    };
    win.window = win;
    vm.runInNewContext(QR_SRC, { window: win, globalThis: win, document: doc, Math, Number, String, Boolean, Array, Set, Map, isFinite });
    const entries = opts.entries || [];
    const ui = {
        widget: { _iFrame: { getBoundingClientRect: () => ({ left: 0, top: 0 }), contentDocument: cv.ownerDocument }, activeChart: () => ch },
        currentSymbol: 'XAUUSD',
        currentAsk: 3750.2,
        currentBid: 3750.0,
        positions: opts.positions || [],
        orders: [],
        getTheme: () => ({ isDark: true }),
        _getSymbolDecimals: () => 2,
        _getAllChartGroupEntries: () => entries,
        _getLineCanvasHitMetrics: (ad) => ad._m || null,
        _getMainChartPriceAtClientY: (_cv, cy) => 3800 - cy * 0.25,
        _getMainChartPaneCanvas: () => cv
    };
    const deps = {
        getMobileViewportMetrics: () => ({ vw: win.innerWidth, vh: win.innerHeight, bottomOffset: 0, isMobileLayout: Boolean(opts.mobile), isTouchMode: Boolean(opts.mobile) }),
        getChartPaneWidgets: () => [pw]
    };
    return { QR: win.TVCrosshairQuickRail, cs, pw, doc, cv, ui, deps, dispatched, win };
}

test('getMainPaneCrosshairState respects Arrow cursor, hidden flag, off-pane & tracking mode', () => {
    const h = createHarness();
    assert.equal(h.QR.getMainPaneCrosshairState(h.ui, h.deps.getChartPaneWidgets).visible, true);
    h.cs.areLinesVisible = false;
    assert.equal(h.QR.getMainPaneCrosshairState(h.ui, h.deps.getChartPaneWidgets).visible, false);
    h.cs.areLinesVisible = true;
    h.cs.linesShouldBeHidden = () => true;
    assert.equal(h.QR.getMainPaneCrosshairState(h.ui, h.deps.getChartPaneWidgets).visible, false);
    h.cs.linesShouldBeHidden = () => false;
    h.cs.pane = { id: 'subpane' };
    assert.equal(h.QR.getMainPaneCrosshairState(h.ui, h.deps.getChartPaneWidgets).visible, false);
});

test('syncCrosshairQuickRail hides when moving vertically from inside rail onto order box', () => {
    const posEntry = [1001, { destroyed: false, posLine: { _m: { y: 120, cache: { top: 108, bottom: 132 } } } }];
    const h = createHarness({ entries: [posEntry] });
    assert.equal(h.QR.syncCrosshairQuickRail(h.ui, { clientX: 500, clientY: 260 }, h.cv.ownerDocument, h.cv, {}, h.deps), true);
    assert.notEqual(h.doc.getElementById('tv-crosshair-quick-rail').style.display, 'none');

    // Move vertically inside rail onto order box Y=120 -> must forward move AND hide immediately
    h.ui._isPointerInCrosshairRail = true;
    assert.equal(h.QR.syncCrosshairQuickRail(h.ui, { clientX: 980, clientY: 120 }, h.cv.ownerDocument, h.cv, { fromParentDoc: true }, h.deps), false);
    assert.equal(h.doc.getElementById('tv-crosshair-quick-rail').style.display, 'none');
    assert.equal(h.dispatched.length, 1);
    assert.equal(h.dispatched[0].clientY, 120);
});

test('mobile shows quick rail ONLY when crosshair lines are visible (not normal scroll or drawing tool)', () => {
    // Plain mobile state (no crosshair visible): hidden both on scroll/move and on plain empty tap
    const hMob = createHarness({ mobile: true, vw: 390, vh: 844, cs: { visible: false }, trackingActive: false });
    assert.equal(hMob.QR.syncCrosshairQuickRail(hMob.ui, { clientX: 180, clientY: 220 }, hMob.cv.ownerDocument, hMob.cv, {}, hMob.deps), false);
    assert.equal(hMob.QR.showMobileEmptyTapHud(hMob.ui, hMob.cv, 220, hMob.cv.ownerDocument, hMob.deps), false);

    // Mobile crosshair tracking active + crosshairHold (isCleanChartMode=true, isDrawingToolCleanMode=false)
    const hTrack = createHarness({
        mobile: true, vw: 390, vh: 844,
        cs: { visible: true, y: 240, price: 3740 },
        trackingActive: true,
        draftModes: { isCleanChartMode: () => true, isDrawingToolCleanMode: () => false }
    });
    assert.equal(hTrack.QR.syncCrosshairQuickRail(hTrack.ui, null, hTrack.cv.ownerDocument, hTrack.cv, { fromCrosshair: true, touchCrosshair: true }, hTrack.deps), true);
    assert.notEqual(hTrack.doc.getElementById('tv-crosshair-quick-rail').style.display, 'none');

    // Drawing tool active still blocks quick rail
    hTrack.win.TVDraftOrderModes.isDrawingToolCleanMode = () => true;
    assert.equal(hTrack.QR.syncCrosshairQuickRail(hTrack.ui, null, hTrack.cv.ownerDocument, hTrack.cv, { fromCrosshair: true, touchCrosshair: true }, hTrack.deps), false);
    assert.equal(hTrack.doc.getElementById('tv-crosshair-quick-rail').style.display, 'none');
});
