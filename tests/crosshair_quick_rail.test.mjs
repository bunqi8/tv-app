import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUI_SRC = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/crosshair_rail_ui.js'), 'utf8');
const QR_SRC = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/crosshair_quick_rail.js'), 'utf8');

function createHarness(opts = {}) {
    const els = new Map();
    const makeEl = (tag) => {
        const attrs = {};
        const styleObj = {
            display: '',
            _css: '',
            top: '',
            set cssText(v) {
                this._css = String(v || '');
                const tm = /(?:^|;)top:([^;]+)/.exec(this._css);
                if (tm) this.top = tm[1].trim();
                const dm = /(?:^|;)display:([^;]+)/.exec(this._css);
                if (dm) this.display = dm[1].trim();
            },
            get cssText() { return this._css; }
        };
        const el = {
            tagName: String(tag || 'DIV').toUpperCase(),
            id: '',
            innerHTML: '',
            textContent: '',
            style: styleObj,
            classList: { contains: () => false },
            setAttribute: (k, v) => { attrs[k] = String(v); if (k === 'id') els.set(String(v), el); },
            hasAttribute: (k) => k in attrs,
            removeAttribute: (k) => { delete attrs[k]; },
            getAttribute: (k) => attrs[k] ?? null,
            appendChild: () => {},
            querySelector: (sel) => (sel === '.tv-cqr-px' || sel === '.tv-cqr-btns' || sel === '.tv-cqr-mob-btns' || sel === '.tv-cqr-plus' || sel === '.tv-cqr-mob-x' ? makeEl('span') : null),
            querySelectorAll: () => [] ,
            matches: () => false
        };
        return el;
    };
    const head = makeEl('head');
    head.appendChild = (el) => { if (el.id) els.set(el.id, el); return el; };
    const doc = {
        head,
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
        getMarketStatus: opts.getMarketStatus || undefined,
        TVDraftOrderModes: opts.draftModes || { isCleanChartMode: () => false, isDrawingToolCleanMode: () => false }
    };
    win.window = win;
    const sandbox = { window: win, globalThis: win, document: doc, Math, Number, String, Boolean, Array, Set, Map, isFinite };
    vm.runInNewContext(RUI_SRC, sandbox);
    vm.runInNewContext(QR_SRC, sandbox);
    const entries = opts.entries || [];
    const ui = {
        widget: { _iFrame: { getBoundingClientRect: () => ({ left: 0, top: 0 }), contentDocument: cv.ownerDocument }, activeChart: () => ch },
        currentSymbol: 'XAUUSD',
        lots: opts.lots ?? 0.01,
        _tvRightRailReserve: opts.railReserve ?? 35,
        currentAsk: 3750.2,
        currentBid: 3750.0,
        positions: opts.positions || [],
        orders: [],
        getTheme: () => ({ isDark: true }),
        _getSymbolDecimals: () => 2,
        _getAllChartGroupEntries: () => entries,
        _getLineCanvasHitMetrics: (ad) => ad._m || null,
        _getMainChartPriceAtClientY: (_cv, cy) => 3800 - cy * 0.25,
        _getMainChartPaneCanvas: () => cv,
        openDraftOrderLine: opts.disableDraft ? undefined : (() => {})
    };
    const deps = {
        getMobileViewportMetrics: () => ({ vw: win.innerWidth, vh: win.innerHeight, bottomOffset: 0, isMobileLayout: Boolean(opts.mobile), isTouchMode: Boolean(opts.mobile) }),
        getChartPaneWidgets: () => [pw],
        getMainSeriesPriceToY: () => (px) => (3800 - Number(px)) / 0.25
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
    // Move horizontally/vertically near order card bounds -> must also hide immediately
    assert.equal(h.QR.isYBandClearOfOrders(h.ui, h.cv.ownerDocument, 90, 20, 400, { left: 0, top: 0, width: 1000, height: 600 }, { left: 0, top: 0 }), false);
});

test('mobile keeps quick rail always available, tracks price scale on scroll/tap, and hides near order boxes or drawing tool', () => {
    // Plain mobile state (no crosshair visible): always available & anchored on chart
    const hMob = createHarness({ mobile: true, vw: 390, vh: 844, cs: { visible: false }, trackingActive: false });
    assert.equal(hMob.QR.showMobileEmptyTapHud(hMob.ui, hMob.cv, 220, hMob.cv.ownerDocument, hMob.deps), true);
    const rail = hMob.doc.getElementById('tv-crosshair-quick-rail');
    assert.notEqual(rail.style.display, 'none');
    const firstAnchorPx = hMob.ui._mobQuickRailAnchorPrice;
    const firstTop = parseFloat(rail.style.top);
    assert.ok(firstAnchorPx > 0);
    // No dismiss X button rendered on minimal always-available mobile anchor
    assert.equal(rail.innerHTML.includes('tv-cqr-x'), false);
    assert.ok(hMob.doc.getElementById('tv-cqr-mob-bar'), 'tap opens 44px mobile action bar');

    // Price scale moves (zoom/pan simulated via priceToY shift) during scroll -> rail stays visible and moves Y cleanly
    let shiftPx = 0;
    hMob.deps.getMainSeriesPriceToY = () => (px) => ((3800 - Number(px)) / 0.25) + shiftPx;
    shiftPx = 110;
    hMob.ui._tvChartScrolling = true;
    assert.equal(hMob.QR.syncCrosshairQuickRail(hMob.ui, null, hMob.cv.ownerDocument, hMob.cv, { mobileAuto: true }, hMob.deps), true);
    assert.notEqual(rail.style.display, 'none');
    assert.ok(parseFloat(rail.style.top) > firstTop + 90);

    // Empty area near an order box hides rail
    const nearOrder = createHarness({
        mobile: true, vw: 390, vh: 844, cs: { visible: false },
        entries: [[1001, { destroyed: false, posLine: { _m: { y: 220, cache: { top: 206, bottom: 234 } } } }]]
    });
    assert.equal(nearOrder.QR.syncCrosshairQuickRail(nearOrder.ui, { clientX: 180, clientY: 225 }, nearOrder.cv.ownerDocument, nearOrder.cv, { touchTap: true }, nearOrder.deps), false);

    // Drawing tool active still blocks quick rail (even when already visible)
    const hTrack = createHarness({
        mobile: true, vw: 390, vh: 844,
        cs: { visible: true, y: 240, price: 3740 },
        trackingActive: true,
        draftModes: { isCleanChartMode: () => true, isDrawingToolCleanMode: () => false }
    });
    assert.equal(hTrack.QR.syncCrosshairQuickRail(hTrack.ui, null, hTrack.cv.ownerDocument, hTrack.cv, { fromCrosshair: true, touchCrosshair: true }, hTrack.deps), true);
    hTrack.win.TVDraftOrderModes.isDrawingToolCleanMode = () => true;
    assert.equal(hTrack.QR.syncCrosshairQuickRail(hTrack.ui, null, hTrack.cv.ownerDocument, hTrack.cv, { fromCrosshair: true, touchCrosshair: true }, hTrack.deps), false);
    assert.equal(hTrack.doc.getElementById('tv-crosshair-quick-rail').style.display, 'none');
});

test('computeQuickAxisActionsAtPrice only emits usable buttons', () => {
    const hNoDraft = createHarness({ disableDraft: true });
    assert.equal(hNoDraft.QR.computeQuickAxisActionsAtPrice(hNoDraft.ui, 3760, hNoDraft.deps).actions.length, 0);
    assert.equal(hNoDraft.QR.syncCrosshairQuickRail(hNoDraft.ui, { clientX: 500, clientY: 260 }, hNoDraft.cv.ownerDocument, hNoDraft.cv, {}, hNoDraft.deps), false);

    // Net mode: 0.01 lot BUY @ 3750 already has Dyn SL; at 3740 SL not set -> shows net_sl + draft_buy/draft_sell, omits net_dyn & unsplittable net_split
    const hNet = createHarness({
        positions: [{ ticket: 1, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3750, tp: 0, sl: 0 }]
    });
    hNet.win.TradingEngine = { isNettingMode: () => true, isHybridMode: () => false };
    hNet.ui._getSymbolVolumeSpec = () => ({ min_lot: 0.01, lot_step: 0.01 });
    hNet.ui._getDynamicSlRuleForPos = () => ({ trigger_price: 3735 });
    hNet.ui._queueDynSlConfirm = () => {};
    hNet.ui._queueTargetConfirm = () => {};
    const ctx = hNet.QR.computeQuickAxisActionsAtPrice(hNet.ui, 3740, hNet.deps);
    const ids = ctx.actions.map(a => a.id);
    assert.equal(ids.includes('net_dyn'), false);
    assert.equal(ids.includes('net_split_sl'), false);
    assert.equal(ids.includes('net_sl'), true);
    assert.equal(ids.includes('draft_buy'), true);
    assert.equal(ids.includes('draft_sell'), true);
    assert.equal(ctx.actions.find(a => a.id === 'net_sl').label, '+SL');
    assert.equal(ctx.actions.find(a => a.id === 'draft_buy').label, 'Buy Lmt · 0.01');
    assert.equal(ctx.actions.find(a => a.id === 'draft_sell').label, 'Sell Stp · 0.01');

    // Desktop rail defaults to collapsed '+' clear of _tvRightRailReserve (35px) with translate3d and closed-market dim
    const hClosed = createHarness({ getMarketStatus: () => ({ isOpen: false }), railReserve: 35, lots: 0.05 });
    assert.equal(hClosed.QR.syncCrosshairQuickRail(hClosed.ui, { clientX: 500, clientY: 260 }, hClosed.cv.ownerDocument, hClosed.cv, {}, hClosed.deps), true);
    const dRail = hClosed.doc.getElementById('tv-crosshair-quick-rail');
    assert.equal(dRail.getAttribute('data-expanded'), '0');
    assert.equal(dRail.getAttribute('data-closed'), '1');
    assert.match(dRail.style.transform, /^translate3d\(0,\d+px,0\)$/);
    assert.ok(parseInt(dRail.style.right, 10) >= 40, 'clears right bracket rail reserve');
    assert.match(hClosed.QR.computeQuickAxisActionsAtPrice(hClosed.ui, 3740, hClosed.deps).actions[0].title, /^Market closed · /);
    assert.match(hClosed.QR.computeQuickAxisActionsAtPrice(hClosed.ui, 3740, hClosed.deps).actions[0].label, /0\.05$/);
});

test('paper_accounts and trade_ui normalize BUY/SELL types symmetrically for PnL direction', () => {
    const paSrc = fs.readFileSync(path.join(REPO, 'public/features/paper_accounts.js'), 'utf8');
    assert.ok(paSrc.includes('engine._isBuyType'));
    const tuiSrc = fs.readFileSync(path.join(REPO, 'public/trade_ui.js'), 'utf8');
    assert.ok(tuiSrc.includes('_isBuyPosition(posOrType)'));
    const isBuyFn = new Function('posOrType', tuiSrc.match(/_isBuyPosition\(posOrType\)\s*\{([\s\S]*?)\n\s*\}/)[1]);
    for (const buyLike of ['BUY', 'buy', 'LONG', 'POSITION_TYPE_BUY', 0, '0']) {
        assert.equal(isBuyFn(buyLike), true, `Expected BUY for ${String(buyLike)}`);
        assert.equal(isBuyFn({ type: buyLike }), true);
    }
    for (const sellLike of ['SELL', 'sell', 'SHORT', 'POSITION_TYPE_SELL', 1, '1']) {
        assert.equal(isBuyFn(sellLike), false, `Expected SELL for ${String(sellLike)}`);
        assert.equal(isBuyFn({ type: sellLike }), false);
    }
});
