import assert from 'node:assert/strict';

export const suite = 'crosshair_quick_rail';

export const cases = [
  {
    name: 'loads_all_submodules_and_rail_tracks_crosshair_in_chromium',
    async run({ page, origin }) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => {
        window.__tvLazyScripts = new Map();
        window.TVLazyLoadFeature = (rel) => {
          const clean = String(rel).split('?')[0];
          if (window.__tvLazyScripts.has(clean)) return window.__tvLazyScripts.get(clean);
          const p = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = '/' + clean;
            s.async = false;
            s.onload = () => resolve(clean);
            s.onerror = () => reject(new Error('load failed: ' + clean));
            document.head.appendChild(s);
          });
          window.__tvLazyScripts.set(clean, p);
          return p;
        };
      });
      await page.addScriptTag({ url: `${origin}/features/hover_price_scale/boot.js` });
      await page.evaluate(() => window.__tvHoverScaleBootLoad);

      const loaded = await page.evaluate(() => ({
        bridge: Boolean(window.TVChartBridge),
        tracer: Boolean(window.TVOrderActionTracer),
        css: Boolean(window.TVHoverConfirmCardCss),
        shapes: Boolean(window.TVCanvasCardShapes),
        zoom: Boolean(window.TVPriceScaleZoom),
        pill: Boolean(window.TVUniversalOrdersPill),
        rail: Boolean(window.TVCrosshairQuickRail),
        hps: Boolean(window.TVHoverPriceScale),
      }));
      for (const [k, v] of Object.entries(loaded)) {
        assert.equal(v, true, `Expected ${k} loaded cleanly in Chromium`);
      }

      const res = await page.evaluate(() => {
        const ifEl = document.createElement('iframe');
        ifEl.id = 'tradingview_e2e_1';
        ifEl.style.cssText = 'position:fixed;left:0;top:0;width:1000px;height:600px;border:0;';
        document.body.appendChild(ifEl);
        const cv = document.createElement('canvas');
        cv.width = 960;
        cv.height = 560;
        cv.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:560px;';
        document.body.appendChild(cv);

        const paneState = { id: 'main' };
        const cs = { visible: true, areLinesVisible: true, pane: paneState, x: 400, y: 260, price: 3740, linesShouldBeHidden: () => false, selectPointMode: () => ({ value: () => null }), lockedPane: () => null };
        const pw = { state: () => paneState, canvas: () => cv, hasCanvas: (el) => el === cv, trackingModeEnabled: () => false };
        const ch = { _chartWidget: { paneWidgets: () => [pw], model: () => ({ model: () => ({ crosshairSource: () => cs }) }) } };
        window.tvWidget = { _iFrame: ifEl, activeChart: () => ch, chart: () => ch };

        let movedY = null;
        cv.addEventListener('mousemove', (ev) => { movedY = ev.clientY; });
        const ui = {
          widget: window.tvWidget,
          currentSymbol: 'XAUUSD',
          currentAsk: 3750.2,
          currentBid: 3750.0,
          positions: [],
          orders: [],
          getTheme: () => ({ isDark: true }),
          _getSymbolDecimals: () => 2,
          _getMainChartPaneCanvas: () => cv,
          _getMainChartPriceAtClientY: (_c, cy) => 3800 - cy * 0.2,
          _getAllChartGroupEntries: () => [[1001, { destroyed: false, posLine: { _m: { y: 120, cache: { top: 108, bottom: 132 } } } }]],
          _getLineCanvasHitMetrics: (ad) => ad._m,
        };

        const shownOk = window.TVHoverPriceScale.syncCrosshairQuickRail(ui, { clientX: 500, clientY: 260 }, document, cv, {});
        const rail = document.getElementById('tv-crosshair-quick-rail');
        const railRect = rail ? rail.getBoundingClientRect() : null;
        const shownDisp = rail ? getComputedStyle(rail).display : 'missing';

        cs.areLinesVisible = false;
        const arrowOk = window.TVHoverPriceScale.syncCrosshairQuickRail(ui, { clientX: 500, clientY: 260 }, document, cv, {});
        const arrowDisp = rail ? getComputedStyle(rail).display : 'missing';

        cs.areLinesVisible = true;
        window.TVHoverPriceScale.syncCrosshairQuickRail(ui, { clientX: 500, clientY: 260 }, document, cv, {});
        ui._isPointerInCrosshairRail = true;
        const overOrderOk = window.TVHoverPriceScale.syncCrosshairQuickRail(ui, { clientX: 940, clientY: 120 }, document, cv, { fromParentDoc: true });
        const overOrderDisp = rail ? getComputedStyle(rail).display : 'missing';

        return { shownOk, shownDisp, railTop: railRect?.top, arrowOk, arrowDisp, overOrderOk, overOrderDisp, movedY };
      });

      assert.equal(res.shownOk, true);
      assert.notEqual(res.shownDisp, 'none');
      assert.ok(res.railTop > 200 && res.railTop < 280);
      assert.equal(res.arrowOk, false);
      assert.equal(res.arrowDisp, 'none');
      assert.equal(res.overOrderOk, false);
      assert.equal(res.overOrderDisp, 'none');
      assert.equal(res.movedY, 120);
    },
  },
];
