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
          openDraftOrderLine: () => {},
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
  {
    name: 'mobile_always_available_rail_tracks_price_scale_and_shows_single_pos_pnl_in_chromium',
    async run({ page, origin }) {
      await page.setViewportSize({ width: 390, height: 844 });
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

      const out = await page.evaluate(() => {
        const ifEl = document.createElement('iframe');
        ifEl.id = 'tradingview_e2e_mob';
        ifEl.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:700px;border:0;';
        document.body.appendChild(ifEl);
        const cv = document.createElement('canvas');
        cv.width = 340;
        cv.height = 660;
        cv.style.cssText = 'position:fixed;left:0;top:0;width:340px;height:660px;';
        document.body.appendChild(cv);

        let yShift = 0;
        const ps = { priceToCoordinate: (px) => ((3800 - Number(px)) / 0.25) + yShift };
        const ms = { priceScale: () => ps, firstValue: () => 3750 };
        const paneState = { id: 'main' };
        const cs = { visible: false, areLinesVisible: true, pane: paneState, x: 180, y: 240, price: 3740, linesShouldBeHidden: () => false, selectPointMode: () => ({ value: () => null }), lockedPane: () => null };
        const pw = { state: () => paneState, canvas: () => cv, hasCanvas: (el) => el === cv, trackingModeEnabled: () => false };
        const ch = { _chartWidget: { paneWidgets: () => [pw], model: () => ({ model: () => ({ crosshairSource: () => cs, mainSeries: () => ms }) }) } };
        window.tvWidget = { _iFrame: ifEl, activeChart: () => ch, chart: () => ch };

        const posBuy = { ticket: 201, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3700, current_price: 3750, profit: 50 };
        const ui = {
          widget: window.tvWidget,
          currentSymbol: 'XAUUSD',
          currentAsk: 3750.2,
          currentBid: 3750.0,
          positions: [posBuy],
          orders: [],
          getTheme: () => ({ isDark: true }),
          _getSymbolDecimals: () => 2,
          _getMainChartPaneCanvas: () => cv,
          _getMainChartPriceAtClientY: (_c, cy) => 3800 - cy * 0.25,
          _getAllChartGroupEntries: () => [[201, { destroyed: false, pos: posBuy, posLine: { _m: { y: 100, cache: { left: 20, top: 88, right: 200, bottom: 112 } } } }]],
          _getLineCanvasHitMetrics: (ad) => ad._m,
          _formatMoneyPlain: (v, s = '$') => `${s}${Number(v || 0).toFixed(2)}`,
          _computeAccountProjectionAtPrice: (_pos, projPx) => ({
            balance: 1000,
            equity: 980,
            currencySym: '$',
            posCount: 2,
            targetPosPnl: projPx > 0 ? 50 : 50,
            totalPnl: -20,
            nowTotalPnl: -20,
            projBal: 980,
            nowBal: 980,
          }),
          openDraftOrderLine: () => {},
        };

        const tapOk = window.TVHoverPriceScale.showMobileEmptyTapHud(ui, cv, 260, document);
        const rail = document.getElementById('tv-crosshair-quick-rail');
        const t1 = rail ? parseFloat(rail.style.top) : -1;
        yShift = 80;
        const scrollOk = window.TVHoverPriceScale.syncCrosshairQuickRail(ui, null, document, cv, { mobileAuto: true });
        const t2 = rail ? parseFloat(rail.style.top) : -1;

        ui._touchHoverPinned = true;
        ui._touchPinnedTicket = 201;
        ui._touchPinnedKind = 'main';
        window.TVHoverPriceScale.syncMobileOrderHud(ui);
        const hud = document.getElementById('tv-mobile-order-hud');
        const pnlRowText = document.getElementById('tv-mob-hud-pnl-row')?.textContent || '';
        return { tapOk, scrollOk, t1, t2, hudDisp: hud?.style.display, pnlRowText };
      });

      assert.equal(out.tapOk, true);
      assert.equal(out.scrollOk, true);
      assert.ok(out.t2 > out.t1 + 60, `Expected mobile rail top to track price scale shift: t1=${out.t1}, t2=${out.t2}`);
      assert.notEqual(out.hudDisp, 'none');
      assert.ok(out.pnlRowText.includes('+$50.00'), `Expected individual position PnL +$50.00 instead of opposing account total, got: ${out.pnlRowText}`);
    },
  },
];
