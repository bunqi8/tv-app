import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE_SRC = fs.readFileSync(path.join(REPO, 'public/features/tv_chart_bridge.js'), 'utf8');

function createBridge(opts = {}) {
    const win = { innerWidth: 1280, innerHeight: 800 };
    win.window = win;
    const paneState = { id: 'main' };
    const topCanvas = { tagName: 'CANVAS', getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }) };
    const botCanvas = { tagName: 'CANVAS', clientHeight: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }) };
    const pw = {
        state: () => paneState,
        _state: paneState,
        canvas: () => botCanvas,
        _topCanvasBinding: { canvasElement: topCanvas },
        trackingModeEnabled: () => false
    };
    const psApi = Object.assign({
        getVisiblePriceRange: () => ({ from: 100, to: 200 }),
        setVisiblePriceRange: () => {},
        isLocked: () => false,
        getMode: () => 0
    }, opts.psApi || {});
    const cs = Object.assign({
        visible: true,
        areLinesVisible: true,
        pane: paneState,
        x: 200,
        y: 150,
        price: 175,
        linesShouldBeHidden: () => false,
        selectPointMode: () => ({ value: () => null }),
        lockedPane: () => null
    }, opts.cs || {});
    const internalPs = {
        priceToCoordinate: (p) => 600 - (p - 100) * 6,
        coordinateToPrice: (y) => 100 + (600 - y) / 6
    };
    const ms = { priceScale: () => internalPs, firstValue: () => 100 };
    const model = { mainSeries: () => ms, crosshairSource: () => cs };
    const ch = {
        _chartWidget: { paneWidgets: () => [pw], model: () => ({ model: () => model }) },
        getPanes: () => [{ getMainSourcePriceScale: () => psApi }]
    };
    win.tvWidget = { activeChart: () => ch, chart: () => ch };
    vm.runInNewContext(BRIDGE_SRC, { window: win, globalThis: win, Math, Number, String, Boolean, Array });
    return { B: win.TVChartBridge, ch, pw, topCanvas, botCanvas, psApi, cs, paneState };
}

test('TVChartBridge resolves paneWidgets, canvas match, priceToY, and coordinateToChartPrice', () => {
    const h = createBridge();
    assert.equal(h.B.getPaneWidgets(h.ch).length, 1);
    assert.equal(h.B.paneHasCanvas(h.pw, h.topCanvas), true);
    assert.equal(h.B.findPaneStateForCanvas(h.ch, h.topCanvas), h.paneState);

    const p2y = h.B.getMainSeriesPriceToY({});
    assert.equal(p2y(150), 300);
    assert.equal(h.B.coordinateToChartPrice(h.topCanvas, 300, {}), 150);
});

test('TVChartBridge.getMainPriceScaleApi respects lock and Percent/Indexed modes', () => {
    const ok = createBridge({ psApi: { getMode: () => 1 } });
    assert.equal(ok.B.getMainPriceScaleApi({}).isLog, true);

    const locked = createBridge({ psApi: { isLocked: () => true } });
    assert.equal(locked.B.getMainPriceScaleApi({}), null);

    const pct = createBridge({ psApi: { getMode: () => 2 } });
    assert.equal(pct.B.getMainPriceScaleApi({}), null);
});

test('TVChartBridge.triggerLineRedraw updates views and triggers fullUpdate once on mount', () => {
    const h = createBridge();
    let upd = 0; let light = 0; let full = 0;
    const lineObj = {
        _line: {
            id: () => 'src_1',
            updateAllViews: () => { upd++; },
            _model: { lightUpdate: () => { light++; }, fullUpdate: () => { full++; } }
        }
    };
    assert.equal(h.B.triggerLineRedraw(lineObj, { fullUpdateOnce: true }), true);
    assert.equal(h.B.triggerLineRedraw(lineObj, { fullUpdateOnce: true }), true);
    assert.equal(upd, 2);
    assert.equal(light, 2);
    assert.equal(full, 1);
    assert.equal(lineObj._tvFullUpdatedOnMount, true);
});
