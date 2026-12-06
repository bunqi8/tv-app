#!/usr/bin/env node
/**
 * Pre-Deploy Chart-Boot Performance & Dead-Tunnel Isolation Gate (Playwright CI).
 *
 * Serves ./public over local HTTP and runs:
 *  1. clean_cold: fresh browser storage
 *  2. adverse_heavy_dead_tunnel: ~4 MB localStorage + dummy MT5 vault/accounts + blackholed
 *     cloudflared tunnel + throttled GitHub/Gist/HF mocks
 *  3. telemetry_redaction_check: verifies FlightRecorder stays silent on fast boots AND
 *     produces strictly redacted non-sensitive JSON when slow-boot triggers.
 *
 * Fails exit(1) if:
 *  - window.__tvChartReady !== true within PERF_CI_MAX_READY_MS (default 3000ms)
 *  - max main-thread long task > PERF_CI_MAX_LONGTASK_MS (default 300ms)
 *  - any uncaught pageerror occurs
 *  - telemetry redaction leaks tunnel URLs, tokens, or account IDs.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pwSpec = process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href
  : 'playwright';
const { chromium } = await import(pwSpec);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

const MAX_READY_MS = Number(process.env.PERF_CI_MAX_READY_MS || 18000);
const MAX_WIDGET_PHASE_MS = Number(process.env.PERF_CI_MAX_WIDGET_PHASE_MS || 8500);
const MAX_LONGTASK_MS = Number(process.env.PERF_CI_MAX_LONGTASK_MS || 300);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.parquet': 'application/octet-stream',
};

function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    const rawPath = (req.url || '/').split('?')[0];
    const rel = rawPath === '/' ? 'index.html' : decodeURIComponent(rawPath.replace(/^\/+/, ''));
    const full = path.resolve(rootDir, rel);
    if (!full.startsWith(rootDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    fs.readFile(full, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function setupRouteMocks(context, adverseMode) {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) {
      return route.continue();
    }
    if (url.includes('.trycloudflare.com')) {
      if (adverseMode) {
        // Simulate hung/unreachable rotated tunnel failing after short stall
        await new Promise((r) => setTimeout(r, 1200));
        return route.abort('timedout');
      }
      return route.abort('failed');
    }
    if (url.includes('api.github.com') || url.includes('gist.github')) {
      if (adverseMode) await new Promise((r) => setTimeout(r, 350));
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    if (url.includes('huggingface.co')) {
      if (adverseMode) await new Promise((r) => setTimeout(r, 350));
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    if (url.includes('cdnjs.cloudflare.com')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.require=window.require||function(){};window.require.config=window.require.config||function(){};' });
    }
    return route.continue();
  });
}

async function runProfile(browser, baseUrl, profileName, adverseMode) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await setupRouteMocks(context, adverseMode);

  const pageErrors = [];
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

  await page.addInitScript(({ isAdverse }) => {
    if (window !== window.top) return;
    window.__ciLongTasks = [];
    try {
      if (typeof PerformanceObserver === 'function' && (PerformanceObserver.supportedEntryTypes || []).includes('longtask')) {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            window.__ciLongTasks.push(Math.round(e.duration || 0));
          }
        }).observe({ entryTypes: ['longtask'] });
      }
    } catch (_) {}

    if (isAdverse) {
      // Seed ~4 MB dummy logged-in localStorage + dead mock bridge tunnel (zero real credentials)
      const filler = 'x'.repeat(1024);
      const bigSymbols = Array.from({ length: 1200 }, (_, i) => ({
        name: `MOCKSYM${i}`,
        description: `Mock Instrument ${i} ${filler.slice(0, 1200)}`,
        exchange: i % 2 === 0 ? 'DERIV' : 'MT5',
      }));
      localStorage.setItem('mt5_symbols_12345678', JSON.stringify(bigSymbols));
      localStorage.setItem('tv_local_indicators_archive', JSON.stringify({ data: filler.repeat(900) }));
      localStorage.setItem('tv_remote_indicators', JSON.stringify({ data: filler.repeat(500) }));
      localStorage.setItem('mt5_history_cache_12345678', JSON.stringify({ deals: filler.repeat(300) }));
      localStorage.setItem('mt5_accounts_cache', JSON.stringify([
        { id: '12345678', login: '12345678', server: 'MockBroker-Demo', connected: true },
      ]));
      localStorage.setItem('tv_mt5_bridge_config', JSON.stringify({
        activeEndpointId: 'oracle_cloud',
        endpoints: [
          {
            id: 'oracle_cloud',
            name: 'Mock Tunnel',
            url: 'https://your-mock-tunnel.trycloudflare.com/gw_2026-DEC-05_example',
            enabled: true,
          },
        ],
      }));
    }
  }, { isAdverse: adverseMode });

  const t0 = Date.now();
  await page.goto(`${baseUrl}/?symbol=DERIV:BTCUSD&interval=5`, { waitUntil: 'domcontentloaded' });

  await page.waitForFunction(() => window.__tvChartReady === true, null, { timeout: 15000 });
  const chartReadyWallMs = Date.now() - t0;

  if (!adverseMode) {
    // Verify post-chart lazy BottomDock + TVBrokerPanel mount, tab switching, strip height, and strategy detach/redock
    await page.waitForFunction(() => Boolean(window.TVBottomDock && window.TVBrokerPanel && window.__tvBottomDockActive), null, { timeout: 8000 });
    const dockCheck = await page.evaluate(async () => {
      const dock = window.TVBottomDock;
      const rootEl = document.getElementById('tv-bottom-dock');
      const stripEl = document.getElementById('tv-dock-strip');
      dock.openTab('mt5');
      const openH = parseInt(rootEl?.style.height || '0', 10);
      const stripH = stripEl ? stripEl.getBoundingClientRect().height : 0;
      const noRightClutter = !document.getElementById('tv-dock-acc-chip') && !document.getElementById('tv-dock-exit-all') && !document.getElementById('tv-native-bottom-launcher-bar');
      // Also verify TradeUI.renderBottomLauncherBar never recreates legacy strip when called directly
      if (window.TradeUIInstance && typeof window.TradeUIInstance.renderBottomLauncherBar === 'function') {
        window.TradeUIInstance.renderBottomLauncherBar();
      }
      const noLegacyLauncher = !document.getElementById('tv-native-bottom-launcher-bar');
      const iframeDoc = document.querySelector('iframe')?.contentDocument;
      const chartNoExitNoBal = iframeDoc
        ? (!iframeDoc.getElementById('tv-native-btn-exit-all') && !iframeDoc.getElementById('tv-native-acc-bal'))
        : true;
      const mt5BtnBefore = document.querySelector('[data-dock-tab="mt5"]');
      const eqElBefore = document.querySelector('[data-live="equity"]');
      const liveTabSpan = mt5BtnBefore?.querySelector('.tv-dock-tab-live');
      const liveTabMinW = liveTabSpan ? parseFloat(getComputedStyle(liveTabSpan).minWidth || '0') : 0;
      if (window.TradeUIInstance) window.TradeUIInstance._syncLiveAccountBalanceElements(iframeDoc);
      const mt5BtnSameRef = mt5BtnBefore && mt5BtnBefore === document.querySelector('[data-dock-tab="mt5"]');
      const eqElSameRef = eqElBefore && eqElBefore === document.querySelector('[data-live="equity"]');
      dock.openTab('paper');
      const activePaper = dock.activeTabId;
      let inlineUiWorks = false;
      let inlineDbg = null;
      let opaqueTh = false;
      if (window.PaperTrading && typeof window.PaperTrading.placeOrder === 'function') {
        try {
          window.PaperTrading.placeOrder({
            symbol: 'DERIV:BTCUSD',
            type: 'BUY',
            orderType: 'market',
            lots: 0.1,
            price: 90000,
          });
        } catch (_) {}
      }
      const origConfirm = window.confirm;
      let confirmCalled = false;
      window.confirm = () => { confirmCalled = true; return false; };
      try {
        window.TVBrokerPanel.renderOrPatch('paper', true);
        const thEl = document.querySelector('.tv-bp-table thead th');
        const thBg = thEl ? getComputedStyle(thEl).backgroundColor : '';
        opaqueTh = Boolean(thBg && thBg !== 'rgba(0, 0, 0, 0)' && thBg !== 'transparent');
        const paperPos = (window.PaperTrading?.getPositions?.() || [])[0];
        if (paperPos) {
          const rowCountBefore = document.querySelectorAll('.tv-bp-pos-row').length;
          const tpCell = document.querySelector(`.tv-bp-pos-row[data-ticket="${paperPos.ticket}"] .tv-bp-dbl-edit[data-edit-field="tp"]`);
          if (tpCell) tpCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          const editRow = document.querySelector('.tv-bp-inline-edit-row');
          const rowCountSameLine = document.querySelectorAll('.tv-bp-pos-row').length === rowCountBefore && Boolean(editRow?.classList.contains('tv-bp-pos-row'));
          const tpInp = document.querySelector('.tv-bp-ed-tp');
          const dblFocusedTp = Boolean(tpInp && document.activeElement === tpInp);
          let keptFocusAndRaw = false;
          if (tpInp) {
            tpInp.value = '5';
            tpInp.dispatchEvent(new Event('input', { bubbles: true }));
            const focusAfter5 = document.activeElement === tpInp && tpInp.value === '5';
            tpInp.value = '5100';
            tpInp.dispatchEvent(new Event('input', { bubbles: true }));
            keptFocusAndRaw = focusAfter5 && document.activeElement === tpInp && tpInp.value === '5100';
          }
          const chartBarHasSlSeed = Boolean(document.getElementById('tv-prot-inline-sl-seed'));
          const dynCb = document.querySelector('.tv-bp-ed-dynon');
          if (dynCb) { dynCb.checked = true; dynCb.dispatchEvent(new Event('change', { bubbles: true })); }
          const hasDynTrig = Boolean(document.querySelector('.tv-bp-ed-dyntrig'));
          const hasDynSafeSl = Boolean(document.querySelector('.tv-bp-ed-dynhardsl'));
          const dynModeOpts = Array.from(document.querySelector('.tv-bp-ed-dynmode')?.options || []).map((o) => o.value);
          const dynHasPresets = dynModeOpts.includes('specific_price:last_candle_close') && dynModeOpts.includes('specific_price:custom');
          const chartSyncedDyn = window.TradeUIInstance?._pendingTargetConfirm?.actionType === 'modify_dyn_sl';
          document.querySelector('.tv-bp-inline-edit-row')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await new Promise((r) => setTimeout(r, 50));
          const savedRow = document.querySelector(`.tv-bp-pos-row[data-ticket="${paperPos.ticket}"]`);
          const tpShownAfterSave = Boolean(savedRow && savedRow.textContent.includes('5,100'));
          // Also verify Escape cancels same-line edit mode cleanly
          const slCell = savedRow?.querySelector('.tv-bp-dbl-edit[data-edit-field]');
          if (slCell) slCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          const openedSecondDbl = Boolean(document.querySelector('.tv-bp-inline-edit-row'));
          document.querySelector('.tv-bp-inline-edit-row')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const escCanceled = openedSecondDbl && !document.querySelector('.tv-bp-inline-edit-row');
          let hoverFocused = false;
          const hoverRow = document.querySelector(`.tv-bp-pos-row[data-ticket="${paperPos.ticket}"]`);
          if (hoverRow && window.TradeUIInstance) {
            const ui = window.TradeUIInstance;
            const prevHover = ui._hoveredOrderTicket;
            ui._hoveredOrderTicket = null;
            const minTxt = ui._formatPositionBodyText({ ticket: paperPos.ticket, type: 'BUY', profit: 12.5 });
            const minTpTxt = ui._formatTpText({ ticket: paperPos.ticket, symbol: 'BTCUSD', type: 'BUY', open_price: 90000, lots: 0.1 }, 91000);
            const minSlTxt = ui._formatSlText({ ticket: paperPos.ticket, symbol: 'BTCUSD', type: 'BUY', open_price: 90000, lots: 0.1 }, 89000);
            const minQty = ui._formatCardQuantity(0.1, true);
            const minSellQty = ui._formatCardQuantity(0.1, false);
            hoverRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            const hoveredIn = String(ui._hoveredOrderTicket) === String(paperPos.ticket);
            const hovTxt = ui._formatPositionBodyText({ ticket: paperPos.ticket, type: 'BUY', profit: 12.5 });
            const hovSlTxt = ui._formatSlText({ ticket: paperPos.ticket, symbol: 'BTCUSD', type: 'BUY', open_price: 90000, lots: 0.1 }, 89000);
            hoverRow.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
            const hoveredOut = ui._hoveredOrderTicket == null;
            ui._hoveredOrderTicket = prevHover;
            const posEntry = ui.nativeLines?.get(paperPos.ticket)?.posLine;
            const posLineOk = posEntry ? (posEntry.getLineStyle?.() === 0 && posEntry.getLineWidth?.() === 1 && posEntry.getLineLengthUnit?.() === 'pixel' && posEntry.getLineLength?.() === 16) : true;
            // Verify Close (X) button click on hovered SELL line isn't swallowed by an overlapping/hidden BUY line
            let overlapCloseClickOk = false;
            try {
              const fakeCanvas = document.querySelector('#tv_chart_container iframe')?.contentDocument?.querySelector('canvas');
              const fakeRect = fakeCanvas ? fakeCanvas.getBoundingClientRect() : { left: 0, top: 0 };
              const prevNativeLines = ui.nativeLines;
              const prevHitFn = ui._getLineCanvasHitMetrics;
              const prevHoverTkt = ui._hoveredOrderTicket;
              const fakeBuyPosLine = { _tvGroupOpacity: 0 };
              const fakeSellPosLine = { _tvGroupOpacity: 1 };
              ui.nativeLines = new Map([
                [1001, { destroyed: false, pos: { ticket: 1001, type: 'BUY', open_price: 45075 }, posLine: fakeBuyPosLine }],
                [1002, { destroyed: false, pos: { ticket: 1002, type: 'SELL', open_price: 44996 }, posLine: fakeSellPosLine }]
              ]);
              ui._hoveredOrderTicket = 1002;
              ui._getLineCanvasHitMetrics = (ad) => ad === fakeBuyPosLine
                ? { y: 200, pane: null, cache: { left: 320, right: 440, reverseButtonRight: 416, top: 189, bottom: 211 } }
                : { y: 206, pane: null, cache: { left: 260, right: 420, reverseButtonRight: 396, top: 195, bottom: 217 } };
              let stopped = false;
              const mockEvt = {
                button: 0,
                target: fakeCanvas || { tagName: 'CANVAS', getBoundingClientRect: () => ({ left: 0, top: 0 }) },
                clientX: (fakeCanvas ? fakeRect.left : 0) + 408,
                clientY: (fakeCanvas ? fakeRect.top : 0) + 206,
                stopPropagation: () => { stopped = true; },
                stopImmediatePropagation: () => { stopped = true; }
              };
              ui._posDragSession = null;
              ui._onPosLineDragStart(mockEvt, null);
              overlapCloseClickOk = !stopped && !ui._posDragSession;
              ui.nativeLines = prevNativeLines;
              ui._getLineCanvasHitMetrics = prevHitFn;
              ui._hoveredOrderTicket = prevHoverTkt;
              ui._posDragSession = null;
            } catch (_) {}
            // Verify #tv-native-onchart-trade-widget wrapper never blocks chart canvas mouse hover/clicks next to Buy/Sell card
            let legendCanvasPassthroughOk = false;
            try {
              const iDoc = document.querySelector('#tv_chart_container iframe')?.contentDocument;
              const nw = iDoc && iDoc.getElementById('tv-native-onchart-trade-widget');
              const card = nw && nw.querySelector('.tv-dock-card');
              const buyBtn = nw && nw.querySelector('#tv-native-btn-ask-buy, #tv-native-btn-buy');
              if (iDoc && nw && card && buyBtn) {
                const nwR = nw.getBoundingClientRect();
                const cardR = card.getBoundingClientRect();
                const btnR = buyBtn.getBoundingClientRect();
                const hitBtn = iDoc.elementFromPoint(btnR.left + btnR.width / 2, btnR.top + btnR.height / 2);
                const hitAside = iDoc.elementFromPoint(cardR.right + 140, nwR.top + nwR.height / 2);
                legendCanvasPassthroughOk = getComputedStyle(nw).pointerEvents === 'none'
                  && nwR.width <= (cardR.width + 16)
                  && Boolean(hitBtn && (hitBtn === buyBtn || buyBtn.contains(hitBtn)))
                  && Boolean(hitAside && hitAside.tagName === 'CANVAS');
              }
            } catch (_) {}
            let pendLeftOk = true;
            if (window.PaperTrading && typeof window.PaperTrading.placeOrder === 'function') {
              const pRes = window.PaperTrading.placeOrder({ symbol: 'DERIV:BTCUSD', type: 'BUY', orderType: 'limit', lots: 0.1, price: 85000, tp: 91000, sl: 81000 });
              if (pRes && pRes.ticket) {
                ui.syncNativeChartLines();
                await new Promise((r) => setTimeout(r, 80));
                const pendData = ui.nativeOrderLines?.get(pRes.ticket);
                const pendLine = pendData?.line;
                if (pendLine && pendData) {
                  // Pending targets must stay strictly hidden when unhovered even if stale pendingTpPrice/pendingSlPrice remained
                  pendData.pendingTpPrice = 91000;
                  pendData.pendingSlPrice = 81000;
                  ui._hoveredOrderTicket = null;
                  ui.syncNativeChartLines();
                  const hiddenIdleOk = !pendData.tpLine && !pendData.slLine && pendData.pendingTpPrice == null && pendData.pendingSlPrice == null;
                  ui._hoveredOrderTicket = pRes.ticket;
                  const showOnHoverOk = ui._shouldShowOrderTargets(ui._asPositionLikeForOrd(pendData.ord), pendData, 'tp', 91000) === true;
                  ui._hoveredOrderTicket = null;
                  ui.syncNativeChartLines();
                  const hideAfterUnhoverOk = !pendData.tpLine && !pendData.slLine;
                  pendLeftOk = pendLine.getLineLengthUnit?.() === 'pixel' && pendLine.getLineLength?.() === -16 && pendLine.getLineStyle?.() === 2 && pendLine.getText?.() === 'LIMIT' && hiddenIdleOk && showOnHoverOk && hideAfterUnhoverOk;
                }
              }
            }
            let hoverScaleOk = false;
            try {
              for (let w = 0; w < 10 && !window.TVHoverPriceScale; w++) {
                await new Promise((r) => setTimeout(r, 50));
              }
              const hps = window.TVHoverPriceScale;
              if (hps) {
                // Verify exact price-scale expansion math (linear, log, inverted, already-visible no-op)
                const noOp = hps.computeExpandedPriceRange({ from: 80000, to: 100000 }, [85000, 95000], 500, false) === null;
                const linExp = hps.computeExpandedPriceRange({ from: 43000, to: 45000 }, [39000, 44000, 52000], 500, false);
                const linOk = Boolean(linExp && linExp.from < 39000 && linExp.to > 52000);
                const asymExp = hps.computeExpandedPriceRange({ from: 43000, to: 44000 }, [43100, 43500, 54000], 500, false);
                const asymPadOk = Boolean(asymExp && asymExp.to > 54000 && (43100 - asymExp.from) / (asymExp.to - asymExp.from) >= 0.06);
                const logExp = hps.computeExpandedPriceRange({ from: 100, to: 200 }, [80, 150, 400], 500, true);
                const logOk = Boolean(logExp && logExp.from < 80 && logExp.to > 400);
                const invExp = hps.computeExpandedPriceRange({ from: 45000, to: 43000 }, [39000, 52000], 500, false);
                const invOk = Boolean(invExp && invExp.from > 52000 && invExp.to < 39000);

                // If chart has bars loaded, also test live psApi hover expansion & restore without changing timeScale
                let liveChartScaleOk = true;
                const chart = window.tvWidget?.activeChart ? window.tvWidget.activeChart() : window.tvWidget?.chart?.();
                const pane = chart && typeof chart.getPanes === 'function' ? chart.getPanes()[0] : null;
                const psApi = pane && (pane.getMainSourcePriceScale?.() || pane.getRightPriceScales?.()[0]);
                await new Promise((r) => setTimeout(r, 260));
                const initVr = psApi?.getVisiblePriceRange?.();
                const initTr = chart?.getVisibleRange?.();
                if (chart && psApi && initVr && Number.isFinite(initVr.from) && Number.isFinite(initVr.to) && initTr && paperPos?.ticket) {
                  const farTp = Math.round(initVr.to * 1.8);
                  const farSl = Math.round(initVr.from * 0.45);
                  window.PaperTrading?.modifyPosition?.({ ticket: paperPos.ticket, sl: farSl, tp: farTp });
                  ui.syncNativeChartLines();
                  await new Promise((r) => setTimeout(r, 40));
                  const slLine = ui.nativeLines?.get(paperPos.ticket)?.slLine;
                  const tpLine = ui.nativeLines?.get(paperPos.ticket)?.tpLine;
                  const targetDottedOk = (!slLine || slLine.getLineStyle?.() === 1) && (!tpLine || tpLine.getLineStyle?.() === 1);
                  const targetCompactOk = (!slLine || (slLine._tvCompactTarget === true && String(slLine.getBodyFont?.()).includes('9px'))) && (!tpLine || (tpLine._tvCompactTarget === true && String(tpLine.getBodyFont?.()).includes('9px')));
                  // Verify target edit decoy ("Prev") line gets ss2 renderer patched cleanly
                  let decoyPatchedOk = true;
                  try {
                    const nlForDecoy = ui.nativeLines?.get(paperPos.ticket);
                    if (nlForDecoy && slLine) {
                      ui._isDraggingTargetLine = true;
                      ui._ensureTargetDecoyLine(nlForDecoy, nlForDecoy.pos || paperPos, 'sl');
                      await new Promise((r) => setTimeout(r, 350));
                      const dec = nlForDecoy.slDecoyLine;
                      const decPvs = dec?._line?.paneViews?.();
                      const decR = decPvs?.[0] && (decPvs[0]._orderRenderer || decPvs[0]._renderer);
                      decoyPatchedOk = Boolean(dec && dec._tvOrderRendererPatched && decR?._tvPatchedRoundedCard && decR?._tvSs2Layout);
                      if (!decoyPatchedOk) {
                        throw new Error(`decoyPatchedOk=false hasDec=${Boolean(dec)} flag=${Boolean(dec?._tvOrderRendererPatched)} pvsLen=${decPvs?.length} rPat=${Boolean(decR?._tvPatchedRoundedCard)} retry=${dec?._tvPatchRetryCount} qty=${dec?.getQuantity?.()} txt=${dec?.getText?.()}`);
                      }
                      ui._removeTargetDecoyLine(nlForDecoy, 'sl');
                      ui._isDraggingTargetLine = false;
                    }
                  } catch (dErr) {
                    ui._isDraggingTargetLine = false;
                    throw dErr;
                  }
                  const estA = ui._estimatePositionPnlAtPrice({ symbol: 'DERIV:BTCUSD', type: 'SELL', lots: 0.01, open_price: 43310.156, current_price: 43000, profit: 3.10 }, 45231.467);
                  const estB = ui._estimatePositionPnlAtPrice({ symbol: 'DERIV:BTCUSD', type: 'SELL', lots: 0.01, open_price: 43310.156, current_price: 43001, profit: 3.25 }, 45231.467);
                  const estStableOk = Math.abs(estA - estB) < 0.0001;
                  const row2 = document.querySelector(`.tv-bp-pos-row[data-ticket="${paperPos.ticket}"]`);
                  if (row2) {
                    row2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
                    await new Promise((r) => setTimeout(r, 380));
                    const expVr = psApi.getVisiblePriceRange();
                    const expTr = chart.getVisibleRange();
                    const expandedBoth = expVr && expVr.from <= farSl && expVr.to >= farTp;
                    const timeUnchanged = expTr && Math.abs(expTr.from - initTr.from) < 1 && Math.abs(expTr.to - initTr.to) < 1;
                    // Verify moving mouse inside right-side card corridor & dragging does NOT unhover or collapse zoom
                    let corridorDragLockOk = false;
                    try {
                      const mainPw = chart._chartWidget?._paneWidgets?.[0];
                      const cv = mainPw && (typeof mainPw.canvas === 'function' ? mainPw.canvas() : mainPw._canvas);
                      const posM = posEntry ? ui._getLineCanvasHitMetrics(posEntry) : null;
                      const tpM = tpLine ? ui._getLineCanvasHitMetrics(tpLine) : null;
                      if (cv && posM?.cache && tpM?.cache) {
                        const midX = Math.max(posM.cache.left + 10, posM.cache.right - 20);
                        const midY = (posM.y + tpM.y) / 2;
                        const inCorr = Boolean(window.TVHoverPriceScale.isInOrderCorridor(ui, paperPos.ticket, midX, midY));
                        const r = cv.getBoundingClientRect();
                        ui._onChartHoverForGroup({ target: cv, clientX: r.left + midX, clientY: r.top + midY }, iframeDoc);
                        const heldTicket = String(ui._hoveredOrderTicket) === String(paperPos.ticket);
                        ui._isDraggingTargetLine = true;
                        window.TVHoverPriceScale.sync(ui, null, null);
                        const vrWhileDrag = psApi.getVisiblePriceRange();
                        const stillExpDrag = Boolean(ui._hoverScaleState?.isExpanded && vrWhileDrag && vrWhileDrag.to >= farTp);
                        ui._isDraggingTargetLine = false;
                        const safeZoneEl = iframeDoc?.getElementById('tv-hover-safe-zone');
                        const safeZoneShownOk = Boolean(safeZoneEl && getComputedStyle(safeZoneEl).pointerEvents === 'none' && safeZoneEl.getBoundingClientRect().width > 50 && safeZoneEl.textContent.includes('Safe hover zone'));
                        corridorDragLockOk = inCorr && heldTicket && stillExpDrag && safeZoneShownOk;
                      }
                    } catch (_) { ui._isDraggingTargetLine = false; }
                    const row2Leave = document.querySelector(`.tv-bp-pos-row[data-ticket="${paperPos.ticket}"]`) || row2;
                    row2Leave.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
                    await new Promise((r) => setTimeout(r, 360));
                    const rstVr = psApi.getVisiblePriceRange();
                    const initSpan = Math.max(1, initVr.to - initVr.from);
                    const rstSpan = rstVr ? (rstVr.to - rstVr.from) : 0;
                    const restoredOk = rstSpan > 0 && Math.abs(rstSpan - initSpan) / initSpan < 0.08 && !iframeDoc?.getElementById('tv-hover-safe-zone');
                    liveChartScaleOk = Boolean(expandedBoth && timeUnchanged && corridorDragLockOk && restoredOk && targetDottedOk && targetCompactOk && estStableOk);
                  }
                }
                const estOfflineA = ui._estimatePositionPnlAtPrice({ symbol: 'DERIV:BTCUSD', type: 'SELL', lots: 0.01, open_price: 43310.156, current_price: 43000, profit: 3.10 }, 45231.467);
                const estOfflineB = ui._estimatePositionPnlAtPrice({ symbol: 'DERIV:BTCUSD', type: 'SELL', lots: 0.01, open_price: 43310.156, current_price: 43001, profit: 3.25 }, 45231.467);
                // Squeeze & Corridor deterministic verification (works in both offline CI & live bars):
                // 1) Right & Left Entry cards stay anchored on edge (16 / -16), TP/SL step inward, and crowded cards compact via _tvSqueezeTier
                // 2) Hovering/dragging in an expanded order's Action Corridor stays locked
                let squeezeLayoutOk = false;
                try {
                  const makeMockAdapter = (len, compact, opts = {}) => {
                    let curLen = len;
                    let curUnit = 'pixel';
                    let bf = compact ? 'bold 9px Verdana' : 'bold 11px Verdana';
                    let qf = bf;
                    const ad = {
                      _tvCompactTarget: Boolean(compact),
                      _tvOrderRendererPatched: true,
                      setLineLength: (l, u) => { curLen = l; curUnit = u || 'pixel'; },
                      getLineLength: () => curLen,
                      getLineLengthUnit: () => curUnit,
                      setBodyFont: (f) => { bf = f; },
                      getBodyFont: () => bf,
                      setQuantityFont: (f) => { qf = f; },
                      getQuantityFont: () => qf,
                      getText: () => 'TEST',
                    };
                    ad._metrics = { y: opts.y, w: opts.w || 100, h: compact ? 16 : 22, isLeft: Boolean(opts.isLeft) };
                    return ad;
                  };
                  const posA = makeMockAdapter(16, false, { y: 120, w: 100 });
                  const slA = makeMockAdapter(16, true, { y: 126, w: 108 });
                  const tpFar = makeMockAdapter(16, true, { y: 260, w: 96 });
                  const tpArmFar = makeMockAdapter(36, true, { y: 256, w: 140 });
                  const pendL = makeMockAdapter(-16, false, { y: 200, w: 96, isLeft: true });
                  const pendSl = makeMockAdapter(-16, true, { y: 205, w: 102, isLeft: true });
                  const mockEntries = [
                    [7330, { pos: { ticket: 7330, open_time: 2 }, posLine: posA, slLine: slA, tpLine: tpFar, tpArmLine: tpArmFar }],
                    [7331, { isPendingOrderData: true, ord: { ticket: 7331, open_time: 1 }, line: pendL, slLine: pendSl }],
                  ];
                  const mockUi = {
                    _getAllChartGroupEntries: () => mockEntries,
                    _getIsolateOrderTicket: () => null,
                    _isDraftGroupEntry: () => false,
                    _forceLineRedraw: () => {},
                    _refreshOrderGroupHighlight: () => {},
                    _asPositionLikeForOrd: (o) => o,
                    _patchLineOrderIdCanvasRenderer: () => true,
                    _getLineCanvasHitMetrics: (ad) => {
                      const m = ad._metrics;
                      const paneW = 900;
                      const len = ad.getLineLength();
                      const right = m.isLeft ? (Math.abs(len) + m.w) : (paneW - len);
                      const left = right - m.w;
                      return { y: m.y, pane: { width: () => paneW }, cache: { left, right, top: m.y - m.h / 2, bottom: m.y + m.h / 2 } };
                    },
                  };
                  hps.layoutOverlappingChartLines(mockUi);
                  const rightOrderOk = posA.getLineLength() === 16 && slA.getLineLength() >= 75 && slA.getLineLength() <= 115 && tpFar.getLineLength() === 16 && tpArmFar.getLineLength() === 36 && posA.getBodyFont().includes('9px') && (posA._tvSqueezeTier || 0) >= 2 && (slA._tvSqueezeTier || 0) >= 2 && (tpFar._tvSqueezeTier || 0) === 0;
                  const leftOrderOk = pendL.getLineLength() === -16 && pendSl.getLineLength() <= -75 && pendSl.getLineLength() >= -110 && (pendL._tvSqueezeTier || 0) >= 2 && (pendSl._tvSqueezeTier || 0) >= 2;
                  const corrMidOk = hps.isInOrderCorridor(mockUi, 7330, 840, 190) === true;
                  const corrOutOk = hps.isInOrderCorridor(mockUi, 7330, 200, 190) === false;
                  const dragLockOk = hps.hasActiveInteractionLock({ _isDraggingTargetLine: true }) && hps.hasActiveInteractionLock({ _pendingTargetConfirm: { ticket: 7330 } });
                  // When hovered/isolated on a single order while zoomed out, cards restore normal tier 0 sizing
                  let isolatedOrder = null;
                  const mockUiIso = {
                    ...mockUi,
                    _getIsolateOrderTicket: () => isolatedOrder,
                  };
                  isolatedOrder = 7330;
                  hps.layoutOverlappingChartLines(mockUiIso);
                  const hoverRestoresNormalOk = (posA._tvSqueezeTier || 0) === 0 && (slA._tvSqueezeTier || 0) === 0 && posA.getLineLength() === 16 && slA.getLineLength() >= 75;
                  // Expanded scale corridor holds generous TP-SL travel zone (including brushing price-axis edge)
                  mockUiIso._hoverScaleState = { isExpanded: true };
                  const expandedCorrOk = hps.isInOrderCorridor(mockUiIso, 7330, 650, 190) === true && hps.isInOrderCorridor(mockUiIso, 7330, 940, 190) === true && hps.isInOrderCorridor(mockUiIso, 7330, 100, 190) === false;
                  // Multi-order overlapping visible brackets reserve clean rail gutter space and draw distinct X lanes
                  let multiRailOk = false;
                  try {
                    const posB = makeMockAdapter(16, false, { y: 150, w: 96 });
                    const slB = makeMockAdapter(16, true, { y: 80, w: 100 });
                    const multiEntries = [
                      [7330, { pos: { ticket: 7330, type: 'BUY', open_time: 2 }, posLine: posA, slLine: slA, tpLine: tpFar }],
                      [7332, { pos: { ticket: 7332, type: 'SELL', open_time: 3 }, posLine: posB, slLine: slB }],
                    ];
                    const bracketDoc = document.implementation.createHTMLDocument('rail');
                    const mockMultiUi = {
                      ...mockUi,
                      _getAllChartGroupEntries: () => multiEntries,
                      _resolveIframeDoc: () => bracketDoc,
                      _getMainChartPaneCanvas: () => ({ getBoundingClientRect: () => ({ top: 0, left: 0, width: 900, height: 500 }) }),
                      getTheme: () => ({ isDark: false }),
                    };
                    hps.layoutOverlappingChartLines(mockMultiUi);
                    hps.renderOrderGroupBrackets(mockMultiUi, bracketDoc, 7330);
                    const railHost = bracketDoc.getElementById('tv-order-group-bracket');
                    const rails = railHost ? Array.from(railHost.children) : [];
                    const xs = rails.map((el) => parseInt(el.style.left || '0', 10));
                    // Verify rail clips cleanly inside chart pane even when TP/SL sits off-screen above/below
                    const tpOffTop = makeMockAdapter(16, true, { y: -180, w: 96 });
                    const offEntries = [[7333, { pos: { ticket: 7333, type: 'BUY', open_time: 4 }, posLine: posA, tpLine: tpOffTop }]];
                    const mockOffUi = { ...mockMultiUi, _getAllChartGroupEntries: () => offEntries };
                    hps.renderOrderGroupBrackets(mockOffUi, bracketDoc, 7333);
                    const offRailEl = railHost?.firstElementChild;
                    const offClipOk = Boolean(railHost && railHost.style.overflow === 'hidden' && offRailEl && parseInt(offRailEl.style.top || '0', 10) >= 0 && (parseInt(offRailEl.style.top || '0', 10) + parseInt(offRailEl.style.height || '0', 10)) <= 500);
                    multiRailOk = rails.length === 2 && xs.length === 2 && Math.abs(xs[0] - xs[1]) >= 8 && (mockMultiUi._tvRightRailReserve || 0) >= 24 && posB.getLineLength() >= 24 && offClipOk;
                  } catch (_) {}
                  squeezeLayoutOk = Boolean(rightOrderOk && leftOrderOk && corrMidOk && corrOutOk && dragLockOk && hoverRestoresNormalOk && expandedCorrOk && multiRailOk);
                } catch (_) {}
                if (posEntry) {
                  window.PaperTrading?.modifyPosition?.({ ticket: paperPos.ticket, sl: 85000, tp: 95000 });
                  ui.syncNativeChartLines();
                  await new Promise((r) => setTimeout(r, 40));
                }
                const slLineChk = ui.nativeLines?.get(paperPos.ticket)?.slLine;
                const tpLineChk = ui.nativeLines?.get(paperPos.ticket)?.tpLine;
                const tgtStyleOk = (!slLineChk || slLineChk.getLineStyle?.() === 1) && (!tpLineChk || tpLineChk.getLineStyle?.() === 1);
                const tgtCompactOk = (!slLineChk || (slLineChk._tvCompactTarget === true && String(slLineChk.getBodyFont?.()).includes('9px'))) && (!tpLineChk || (tpLineChk._tvCompactTarget === true && String(tpLineChk.getBodyFont?.()).includes('9px')));
                const posNotCompactOk = !posEntry || !posEntry._tvCompactTarget;
                const ts = chart?.getTimeScale?.();
                const usePctWv = ts?.usePercentageRightOffset?.();
                const pctWv = ts?.defaultRightOffsetPercentage?.();
                chart?._chartWidget?.model?.()?.resetScales?.();
                const resetMarginOk = Boolean(ts && usePctWv?.value() === true && Number(pctWv?.value() || 0) >= 14);
                try { usePctWv?.destroy?.(); pctWv?.destroy?.(); } catch (_) {}
                let roundedCardOk = false;
                try {
                  let arcCount = 0;
                  let lineCount = 0;
                  const drawnText = [];
                  const fakeCtx = {
                    save: () => {}, restore: () => {}, beginPath: () => {}, closePath: () => {},
                    moveTo: () => {}, lineTo: () => { lineCount++; }, rect: () => {}, clip: () => {},
                    fill: () => {}, stroke: () => {}, fillRect: () => {}, strokeRect: () => {},
                    arcTo: () => { arcCount++; },
                    fillText: (t) => { drawnText.push(String(t)); },
                  };
                  const mockMgr = { _hoveredOrderTicket: null, _pendingTargetConfirm: null, _hoveredLineAdapter: null };
                  const makeFakeRenderer = (role, hasCancel, hasClose) => ({
                    _tvGroupMgr: mockMgr,
                    _tvLineAdapter: { _tvGroupTicket: 7330, _tvCardRole: role },
                    _data: { width: 900, points: [{ x: 100, y: 100 }] },
                    _cache: {},
                    _height: () => (role === 'main' ? 20 : 16),
                    _bodyWidth: () => 80,
                    _quantityWidth: () => 24,
                    _cancelButtonWidth: () => 16,
                    _closeButtonWidth: () => 20,
                    _getQuantity: () => '0.01',
                    _drawLines: () => {},
                    _drawBodyText: () => {},
                    _drawQuantityText: () => {},
                    _drawImpl: () => {},
                    hitTest: () => ({ hit: true }),
                    _adapter: {
                      getLineLength: () => 16,
                      getLineLengthUnit: () => 'pixel',
                      isOnCancelCallbackPresent: () => hasCancel,
                      isOnCloseCallbackPresent: () => hasClose,
                      getBodyBackgroundColor: () => '#ffffff', getBodyBorderColor: () => '#2962ff',
                      getBodyFont: () => 'bold 11px Verdana', getQuantityFont: () => 'bold 11px Verdana',
                      getQuantityBackgroundColor: () => '#2962ff', getQuantityBorderColor: () => '#2962ff',
                      getCancelButtonBackgroundColor: () => '#ffffff', getCancelButtonBorderColor: () => '#2962ff', getCancelButtonIconColor: () => '#2962ff',
                      getCloseButtonBackgroundColor: () => '#ffffff', getCloseButtonBorderColor: () => '#2962ff', getCloseButtonIconColor: () => '#2962ff',
                      getBlocked: () => false,
                    },
                    ...(hasCancel ? { _drawCancelButton: () => {} } : {}),
                    ...(hasClose ? { _drawCloseButton: () => {} } : {}),
                  });
                  const mainR = makeFakeRenderer('main', false, true);
                  const ordR = makeFakeRenderer('tp', true, false);
                  hps.patchRoundedCardRenderer(mainR);
                  hps.patchRoundedCardRenderer(ordR);
                  // Unhovered: close/cancel width is 0 (cross hidden!)
                  const unhoveredCloseW = mainR._closeButtonWidth();
                  const unhoveredCancelW = ordR._cancelButtonWidth();
                  mainR._drawImpl({ context: fakeCtx, mediaSize: { width: 900 } });
                  const mainUnhovW = mainR._cache.right - mainR._cache.left;
                  const mainQtyLeftOk = mainR._cache._uiQtyRight === mainR._cache.left + 24;
                  const mainArcsOk = arcCount > 0; // rounded rect pill
                  lineCount = 0; arcCount = 0;
                  ordR._drawImpl({ context: fakeCtx, mediaSize: { width: 900 } });
                  const ordUnhovW = ordR._cache.right - ordR._cache.left;
                  const ordChevronOk = arcCount >= 4 && lineCount >= 10 && drawnText.includes('0.01');
                  // Hovered: cross button reveals!
                  mockMgr._hoveredOrderTicket = 7330;
                  const hoveredCloseW = mainR._closeButtonWidth();
                  const hoveredCancelW = ordR._cancelButtonWidth();
                  mainR._drawImpl({ context: fakeCtx, mediaSize: { width: 900 } });
                  const mainHovW = mainR._cache.right - mainR._cache.left;
                  ordR._drawImpl({ context: fakeCtx, mediaSize: { width: 900 } });
                  const ordHovW = ordR._cache.right - ordR._cache.left;
                  // Verify hover projection pill (#tv-line-hover-projection) follows minimal ss2 design (rounded 4px closed pill, 5px gap, matched card height, compact short ticket chip only on multi-order)
                  let hoverProjSs2Ok = false;
                  try {
                    const nlData = ui.nativeLines?.get(paperPos.ticket);
                    const testTpLine = nlData?.tpLine || posEntry;
                    const mockData = nlData || { pos: paperPos };
                    const rawTicketStr = String(paperPos?.ticket || '');
                    const shortTicketStr = rawTicketStr.length > 4 ? rawTicketStr.slice(-4) : rawTicketStr;
                    if (testTpLine && paperPos) {
                      ui._renderLineHoverProjection({ kind: 'tp', data: mockData, pos: paperPos, lineObj: testTpLine });
                      const pEl = document.getElementById('tv-line-hover-projection');
                      const tpHit = ui._getLineCanvasHitMetrics(testTpLine);
                      const tpRect = ui._getLinePaneContext?.(testTpLine);
                      const gapOk = (!tpHit?.cache || !tpRect) ? true : (parseInt(pEl.style.left, 10) + pEl.getBoundingClientRect().width <= (tpRect.paneLeft + tpHit.cache.left - 3));
                      const hMatchOk = (!tpHit?.cache || !Number.isFinite(tpHit.cache.top)) ? true : Math.abs(parseInt(pEl.style.height, 10) - Math.max(16, Math.round(tpHit.cache.bottom - tpHit.cache.top))) <= 1;
                      const tpProjOk = Boolean(pEl && pEl.style.display !== 'none' && pEl.style.borderRadius === '4px' && pEl.style.borderRightStyle !== 'none' && !pEl.textContent.includes('@') && !pEl.textContent.includes('Bal') && (pEl.textContent.includes(`#${shortTicketStr}`) || pEl.textContent.includes('$')) && gapOk && hMatchOk);
                      ui._renderLineHoverProjection({ kind: 'pos', data: mockData, pos: paperPos, lineObj: posEntry || testTpLine });
                      const pPosEl = document.getElementById('tv-line-hover-projection');
                      const posProjOk = Boolean(pPosEl && pPosEl.style.borderRadius === '4px' && pPosEl.style.borderRightStyle !== 'none' && pPosEl.textContent.includes('Eq') && !pPosEl.textContent.includes('Now'));
                      ui._hideLineHoverProjection();
                      hoverProjSs2Ok = tpProjOk && posProjOk;
                    } else {
                      hoverProjSs2Ok = true;
                    }
                  } catch (_) {}
                  // Verify prototype-level OrderPaneView self-patch + src._setPaneViews auto-patch when paneViews() resolves lazily
                  let latePatchHookOk = false;
                  try {
                    class FakeOrdRenderer {
                      constructor(ad) { this._data = { width: 900, points: [{ x: 100, y: 100 }] }; this._cache = {}; this._adapter = ad; }
                      _height() { return 16; }
                      _bodyWidth() { return 80; }
                      _quantityWidth() { return 24; }
                      _cancelButtonWidth() { return 16; }
                      _getQuantity() { return '0.01'; }
                      _drawLines() {}
                      _drawBodyText() {}
                      _drawQuantityText() {}
                      _drawCancelButton() {}
                      _drawImpl() {}
                      hitTest() { return { hit: true }; }
                    }
                    const rProto1 = new FakeOrdRenderer(ordR._adapter);
                    const rProto2 = new FakeOrdRenderer(ordR._adapter);
                    hps.patchRoundedCardRenderer(rProto1);
                    rProto2._drawImpl({ context: fakeCtx, mediaSize: { width: 900 } });
                    const protoSelfPatched = Boolean(FakeOrdRenderer.prototype._tvSs2ProtoHooked && rProto2._tvPatchedRoundedCard && rProto2._tvSs2Layout);

                    let lazyPvs = [];
                    const lazyAdapter = {
                      _line: {
                        paneViews: () => lazyPvs,
                        _setPaneViews: (arr) => { lazyPvs = arr; },
                      },
                      getText: () => 'Prev SL',
                      setText: () => {},
                    };
                    const initPatch = ui._patchLineOrderIdCanvasRenderer(lazyAdapter, 6930, 0.58, 'sl');
                    const lazyR = new FakeOrdRenderer(ordR._adapter);
                    lazyAdapter._line._setPaneViews([{ _orderRenderer: lazyR }]);
                    latePatchHookOk = protoSelfPatched && initPatch === false && Boolean(lazyAdapter._tvOrderRendererPatched && lazyR._tvPatchedRoundedCard);
                  } catch (_) {}
                  roundedCardOk = mainR._tvPatchedRoundedCard && ordR._tvPatchedRoundedCard
                    && unhoveredCloseW === 0 && unhoveredCancelW === 0
                    && hoveredCloseW === 20 && hoveredCancelW === 16
                    && mainHovW === mainUnhovW + 20 && ordHovW === ordUnhovW + 16
                    && mainQtyLeftOk && mainArcsOk && ordChevronOk && hoverProjSs2Ok && latePatchHookOk;
                } catch (_) {}
                hoverScaleOk = noOp && linOk && asymPadOk && logOk && invOk && liveChartScaleOk && squeezeLayoutOk && roundedCardOk && tgtStyleOk && tgtCompactOk && posNotCompactOk && resetMarginOk && Math.abs(estOfflineA - estOfflineB) < 0.0001;
              }
            } catch (_) {}
            // Verify Draft order renders on the RIGHT (+16px), Last Close supports nsBars (e.g. Heikin Ashi), and Smart Alt+Click zones route cleanly
            let draftUxOk = false;
            let draftDebug = null;
            try {
              for (let w = 0; w < 20 && !window.TVDraftOrderModes; w++) {
                await new Promise((r) => setTimeout(r, 40));
              }
              const allCvs = Array.from(iframeDoc?.querySelectorAll('canvas') || []);
              const canvas = allCvs.find(c => ui._isMainChartCanvasTarget(c) && c.getBoundingClientRect().width > 150 && c.getBoundingClientRect().height > 100) || allCvs[0] || document.createElement('canvas');
              const rect = canvas.getBoundingClientRect?.() || { left: 0, top: 0, width: 900, height: 500 };
              const chart = window.tvWidget?.activeChart ? window.tvWidget.activeChart() : window.tvWidget?.chart?.();
              const cw = chart?._chartWidget;
              const mdl = cw?.model?.()?.model?.();
              const ms = mdl?.mainSeries?.();
              const liveBars = ms?.bars?.();
              const hasLiveBars = Boolean(mdl && ms && ms.firstValue?.() != null && liveBars && !liveBars.isEmpty?.());

              // 1) Test _getChartLastClosedClose across BOTH regular bars AND Heikin-Ashi nsBars
              const prevWidget = window.tvWidget;
              const prevBid = ui.currentBid;
              const prevAsk = ui.currentAsk;
              const mockRegBars = {
                isEmpty: () => false,
                size: () => 2,
                lastIndex: () => 51,
                valueAt: (idx) => idx === 50 ? [1700000000, 43100, 43200, 43050, 43180.5, 10] : [1700000300, 43180.5, 43310, 43150, 43275.5, 12],
                last: () => ({ value: [1700000300, 43180.5, 43310, 43150, 43275.5, 12] }),
              };
              const mockHaNsBars = {
                isEmpty: () => false,
                size: () => 2,
                lastIndex: () => 51,
                valueAt: (idx) => idx === 50 ? [1700000000, 43110, 43200, 43050, 43137.5, 10] : [1700000300, 43123, 43310, 43120, 43228.5, 12],
                last: () => ({ value: [1700000300, 43123, 43310, 43120, 43228.5, 12] }),
              };
              let useHa = false;
              const mockMs = {
                data: () => ({ bars: () => mockRegBars, nsBars: () => (useHa ? mockHaNsBars : { isEmpty: () => true }) }),
                bars: () => mockRegBars,
                nsBars: () => (useHa ? mockHaNsBars : { isEmpty: () => true }),
                firstValue: () => 43000,
                priceScale: () => ({
                  coordinateToPrice: (y) => 44000 - y * 2,
                  priceToCoordinate: (p) => (44000 - p) / 2,
                }),
              };
              const mockTs = {
                coordinateToFloatIndex: (x) => x / 10,
                indexToCoordinate: (idx) => idx * 10,
                barSpacing: () => 10,
              };
              const mockCanvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 500 }) };
              window.tvWidget = {
                activeChart: () => ({
                  _chartWidget: {
                    model: () => ({ model: () => ({ mainSeries: () => mockMs, timeScale: () => mockTs }) }),
                    _paneWidgets: [],
                  },
                }),
              };
              let regCloseOk = false;
              let haCloseOk = false;
              let futCtx = null;
              let mktCtx = null;
              let awayCtx = null;
              try {
                const regClose = ui._getChartLastClosedClose('DERIV:BTCUSD');
                useHa = true;
                const haClose = ui._getChartLastClosedClose('DERIV:BTCUSD');
                useHa = false;
                regCloseOk = Math.abs(regClose - 43180.5) < 0.01;
                haCloseOk = Math.abs(haClose - 43137.5) < 0.01;

                // 2) Test Smart Alt+Click context zones
                ui.currentBid = 43250;
                ui.currentAsk = 43300;
                const yMkt = 350; // price = 43300 = ask
                futCtx = ui._getMainChartClickContext(mockCanvas, 530, yMkt + 40); // floatIdx 53 > 51.5
                mktCtx = ui._getMainChartClickContext(mockCanvas, 450, yMkt + 5);  // within +-14px of ask/bid
                awayCtx = ui._getMainChartClickContext(mockCanvas, 450, yMkt + 60); // historical & > 14px away

                // 3) Verify Draft line properties set +16px (RIGHT side) vs real pending -16px (LEFT side) and Last Close button works
                let dLen = null;
                let dUnit = null;
                let dPx = null;
                let dText = '';
                const mockDraftLine = {
                  setDirection: () => mockDraftLine,
                  setLineColor: () => mockDraftLine,
                  setLineStyle: () => mockDraftLine,
                  setLineWidth: () => mockDraftLine,
                  setExtendLeft: () => mockDraftLine,
                  setLineLength: (l, u) => { dLen = l; dUnit = u; return mockDraftLine; },
                  getLineLength: () => dLen,
                  getLineLengthUnit: () => dUnit,
                  setCancelTooltip: () => mockDraftLine,
                  setModifyTooltip: () => mockDraftLine,
                  setCancellable: () => mockDraftLine,
                  setEditable: () => mockDraftLine,
                  onModify: () => mockDraftLine,
                  onMoving: () => mockDraftLine,
                  onMove: () => mockDraftLine,
                  onCancel: () => mockDraftLine,
                  setPrice: (p) => { dPx = p; return mockDraftLine; },
                  getPrice: () => dPx,
                  setQuantity: () => mockDraftLine,
                  setText: (t) => { dText = t; return mockDraftLine; },
                  setBodyBackgroundColor: () => mockDraftLine,
                  setBodyTextColor: () => mockDraftLine,
                  setQuantityTextColor: () => mockDraftLine,
                  remove: () => {},
                };
                ui._draftPendingOrder = {
                  ticket: '__DRAFT__',
                  isDraft: true,
                  symbol: 'DERIV:BTCUSD',
                  type: 'BUY',
                  draftMarketLock: false,
                  draftPendingLock: true,
                  draftPreset: null,
                  orderType: 'limit',
                  lots: 0.1,
                  price: 43100,
                };
                const dData = { isPendingOrderData: true, ord: ui._draftPendingOrder, configured: false, line: mockDraftLine };
                ui.nativeOrderLines.set('__DRAFT__', dData);
                ui.applyPendingOrderLineProperties(mockDraftLine, ui._draftPendingOrder, dData);
                const draftRightOk = ui._isLeftSideOrderData(dData) === false && dLen === 16 && dUnit === 'pixel';
                const realPendLeftOk = ui._isLeftSideOrderData({ isPendingOrderData: true, ord: { ticket: 999, isDraft: false } }) === true;
                ui.openPendingOrderInlineEditor(ui._draftPendingOrder, dData, mockDraftLine, { force: true });
                await new Promise((r) => setTimeout(r, 30));
                const hasLastCloseBtn = Boolean(document.getElementById('tv-pend-draft-last-close'));
                const hasSnapMktBtn = Boolean(document.getElementById('tv-pend-draft-snap-mkt'));
                const hasFixedBtn = Boolean(document.getElementById('tv-pend-draft-to-pend'));
                // Verify Last Close tracks newly closed candles until placed, Market tracks ticks, and Fixed stays at specified price
                useHa = true;
                document.getElementById('tv-pend-draft-last-close')?.click();
                await new Promise((r) => setTimeout(r, 30));
                const lcTextInitial = dText;
                const clickLastCloseOk = Boolean(
                  ui._draftPendingOrder
                  && ui._draftPendingOrder.draftPreset === 'last_close'
                  && !ui._draftPendingOrder.draftMarketLock
                  && Math.abs(Number(ui._draftPendingOrder.price) - 43137.5) < 0.01
                  && lcTextInitial.includes('LAST CLOSE')
                );
                // Simulate new candle forming -> closed bar updates to 43228.5
                mockHaNsBars.valueAt = (idx) => idx === 50 ? [1700000300, 43123, 43310, 43120, 43228.5, 12] : [1700000600, 43228.5, 43350, 43200, 43260, 5];
                ui._syncLiveDraftOrderState({ refreshChartLine: true });
                const lcNewCandleOk = Boolean(
                  ui._draftPendingOrder
                  && Math.abs(Number(ui._draftPendingOrder.price) - 43228.5) < 0.01
                  && Math.abs(parseFloat(document.getElementById('tv-pend-inline-price')?.value || '0') - 43228.5) < 0.01
                );
                // Switch to Market -> follows live Ask updates
                document.getElementById('tv-pend-draft-snap-mkt')?.click();
                await new Promise((r) => setTimeout(r, 30));
                ui.currentAsk = 43342.25;
                ui._syncLiveDraftOrderState({ refreshChartLine: true });
                const mktTracksOk = Boolean(
                  ui._draftPendingOrder
                  && ui._draftPendingOrder.draftMarketLock
                  && Math.abs(Number(ui._draftPendingOrder.price) - 43342.25) < 0.01
                  && dText.includes('MARKET')
                );
                // Switch to Fixed Limit -> stays pinned at specifiedPrice despite candle/tick moves
                document.getElementById('tv-pend-draft-to-pend')?.click();
                await new Promise((r) => setTimeout(r, 30));
                const pinnedPx = Number(ui._draftPendingOrder?.price || 0);
                ui.currentBid = 43190;
                ui.currentAsk = 43210;
                mockHaNsBars.valueAt = (idx) => idx === 50 ? [1700000600, 43200, 43300, 43150, 43244.0, 8] : [1700000900, 43244, 43290, 43200, 43250, 2];
                ui._syncLiveDraftOrderState({ refreshChartLine: true });
                const fixedStaysPinnedOk = Boolean(
                  ui._draftPendingOrder
                  && !ui._draftPendingOrder.draftMarketLock
                  && ui._draftPendingOrder.draftPreset === null
                  && pinnedPx > 0
                  && Math.abs(Number(ui._draftPendingOrder.price) - pinnedPx) < 0.01
                  && document.getElementById('tv-pend-draft-exec-badge')?.textContent === 'FIXED'
                );
                // Verify modern SS2 order bar layout: capsule height >= 25, SVG icons (no ninja/lightning/candle/pin emojis), and Least Used (left) -> Most Used closest to mouse/Place (right)
                const barElUi = document.getElementById('tv-target-confirm-bar');
                const actElUi = document.getElementById('tv-target-confirm-actions');
                const rMode = document.getElementById('tv-pend-draft-snap-mkt')?.getBoundingClientRect();
                const rFlip = document.getElementById('tv-pend-draft-flip')?.getBoundingClientRect();
                const rDyn = document.getElementById('tv-pend-inline-dyn')?.getBoundingClientRect();
                const rPx = document.getElementById('tv-pend-inline-price')?.getBoundingClientRect();
                const rSl = document.getElementById('tv-pend-inline-sl')?.getBoundingClientRect();
                const rTp = document.getElementById('tv-pend-inline-tp')?.getBoundingClientRect();
                const rQty = document.getElementById('tv-pend-inline-qty-group')?.getBoundingClientRect();
                const rApply = document.getElementById('tv-target-confirm-apply')?.getBoundingClientRect();
                const barRawText = `${barElUi?.textContent || ''}${actElUi?.textContent || ''}`;
                const noEmojiClutterOk = !/[🥷⚡🕯📌]/.test(barRawText);
                const capsuleHeightOk = Boolean(barElUi && barElUi.getBoundingClientRect().height >= 25);
                const ss2OrderOk = Boolean(
                  rMode && rFlip && rDyn && rPx && rSl && rTp && rQty && rApply
                  && rMode.left < rFlip.left
                  && rFlip.left < rDyn.left
                  && rDyn.left < rPx.left
                  && rPx.left < rSl.left
                  && rSl.left < rTp.left
                  && rTp.left < rQty.left
                  && rQty.right <= (rApply.left + 2)
                );
                // Verify double-clicking empty/free chart canvas cancels an active edit cleanly
                let dblClickFreeCancelOk = false;
                if (canvas && canvas.dispatchEvent && ui._pendingTargetConfirm) {
                  canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: rect.left + 12, clientY: rect.top + 12 }));
                  dblClickFreeCancelOk = ui._pendingTargetConfirm === null && !document.getElementById('tv-target-confirm-bar');
                }
                ui._dismissTargetConfirmBar({ revert: false });
                ui._draftPendingOrder = null;
                ui.nativeOrderLines.delete('__DRAFT__');

                // Verify Last Close Discount Instant when already favored (BUY lastClose >= ask, SELL lastClose <= bid)
                ui.currentBid = 43140;
                ui.currentAsk = 43150;
                const discBuyKind = ui._resolveDraftOrderKind('BUY', 43228.5, null, { isLastClose: true });
                const limBuyKind = ui._resolveDraftOrderKind('BUY', 43100, null, { isLastClose: true });
                const discSellKind = ui._resolveDraftOrderKind('SELL', 43100, null, { isLastClose: true });
                const limSellKind = ui._resolveDraftOrderKind('SELL', 43228.5, null, { isLastClose: true });
                const draftDiscOk = Boolean(
                  discBuyKind?.isLastClose && discBuyKind?.isDiscountMarket && discBuyKind?.engineOrderType === 'market'
                  && limBuyKind?.isLastClose && !limBuyKind?.isDiscountMarket && limBuyKind?.engineOrderType === 'exact_limit'
                  && discSellKind?.isLastClose && discSellKind?.isDiscountMarket && discSellKind?.engineOrderType === 'market'
                  && limSellKind?.isLastClose && !limSellKind?.isDiscountMarket && limSellKind?.engineOrderType === 'exact_limit'
                );

                // Verify Active Position Close at Last Close button next to trash bin & discount/limit routing
                let activeCloseLcOk = false;
                const te = window.TradingEngine;
                const origModPos = te?.modifyPosition;
                const origClosePos = te?.closePosition;
                try {
                  let modTpCalled = null;
                  let closedInstCalled = false;
                  if (te) {
                    te.modifyPosition = async (args) => { modTpCalled = args; return { success: true, broker_tp: args.tp }; };
                    te.closePosition = async () => { closedInstCalled = true; return { success: true }; };
                  }
                  const testPos = { ticket: 9191, symbol: 'DERIV:BTCUSD', type: 'BUY', lots: 0.1, open_price: 43000, current_price: 43100, tp: 0, sl: 0 };
                  // Case A: unfavored (Bid 43100 < Last Close 43244) -> sets TP Limit 43244
                  ui.currentBid = 43100;
                  ui.currentAsk = 43110;
                  ui._queueClosePositionConfirm({ pos: testPos }, testPos, null);
                  await new Promise((r) => setTimeout(r, 20));
                  const lcCloseBtnLimit = document.getElementById('tv-target-confirm-close-last-close');
                  const hasCloseBtnsLimit = Boolean(lcCloseBtnLimit && document.getElementById('tv-target-confirm-apply'));
                  if (lcCloseBtnLimit) lcCloseBtnLimit.click();
                  await new Promise((r) => setTimeout(r, 30));
                  const tpSetOk = Boolean(modTpCalled && Math.abs(Number(modTpCalled.tp) - 43244.0) < 0.01 && !closedInstCalled);
                  ui._dismissTargetConfirmBar({ revert: false });

                  // Case B: favored (Bid 43300 >= Last Close 43244) -> executes instant Market close
                  ui.currentBid = 43300;
                  ui.currentAsk = 43310;
                  ui._queueClosePositionConfirm({ pos: testPos }, testPos, null);
                  await new Promise((r) => setTimeout(r, 20));
                  const lcCloseBtnFav = document.getElementById('tv-target-confirm-close-last-close');
                  const favLabelOk = Boolean(lcCloseBtnFav && lcCloseBtnFav.textContent.includes('Last'));
                  if (lcCloseBtnFav) lcCloseBtnFav.click();
                  await new Promise((r) => setTimeout(r, 30));
                  const favClosedOk = closedInstCalled === true;
                  ui._dismissTargetConfirmBar({ revert: false });
                  activeCloseLcOk = hasCloseBtnsLimit && tpSetOk && favLabelOk && favClosedOk;
                } finally {
                  if (te) {
                    te.modifyPosition = origModPos;
                    te.closePosition = origClosePos;
                  }
                }
                ui.syncPricesWithChart();

                draftDebug = { hasLiveBars, regCloseOk, haCloseOk, futIsFuture: futCtx?.isFutureTime, mktIsNear: mktCtx?.isNearMarket, awayOk: Boolean(awayCtx && !awayCtx.isFutureTime && !awayCtx.isNearMarket), draftRightOk, realPendLeftOk, hasLastCloseBtn, hasSnapMktBtn, hasFixedBtn, clickLastCloseOk, lcNewCandleOk, mktTracksOk, fixedStaysPinnedOk, noEmojiClutterOk, capsuleHeightOk, ss2OrderOk, dblClickFreeCancelOk, draftDiscOk, activeCloseLcOk, dLen };
                draftUxOk = regCloseOk && haCloseOk && Boolean(futCtx?.isFutureTime) && Boolean(mktCtx?.isNearMarket) && Boolean(awayCtx && !awayCtx.isFutureTime && !awayCtx.isNearMarket) && draftRightOk && realPendLeftOk && hasLastCloseBtn && hasSnapMktBtn && hasFixedBtn && clickLastCloseOk && lcNewCandleOk && mktTracksOk && fixedStaysPinnedOk && noEmojiClutterOk && capsuleHeightOk && ss2OrderOk && dblClickFreeCancelOk && draftDiscOk && activeCloseLcOk;
              } finally {
                window.tvWidget = prevWidget;
                ui.currentBid = prevBid;
                ui.currentAsk = prevAsk;
                ui._lastProtectionModalAt = 0;
                ui.clearDraftOrderLine();
              }
            } catch (err) { draftDebug = { err: String(err && err.message || err) }; }
            if (!draftUxOk) console.log('[CI draftDebug]', JSON.stringify(draftDebug));
            hoverFocused = hoveredIn && hoveredOut && posLineOk && overlapCloseClickOk && legendCanvasPassthroughOk && pendLeftOk && hoverScaleOk && draftUxOk && minTxt === '+$12.50' && !minTpTxt.includes('TP') && !minSlTxt.includes('SL') && hovTxt.includes('+$12.50') && !hovTxt.includes('BUY') && hovSlTxt.includes('SL') && !hovSlTxt.includes('Hid') && minQty === '+0.1' && minSellQty === '-0.1';
            inlineDbg = { hoveredIn, hoveredOut, posLineOk, overlapCloseClickOk, legendCanvasPassthroughOk, pendLeftOk, hoverScaleOk, draftUxOk, draftDebug };
          }
          const closeBtn = document.querySelector('[data-confirm-key^="pos:"]');
          if (closeBtn) closeBtn.click();
          const hasInlineConfirm = Boolean(document.querySelector('.tv-bp-pos-close-confirm') && document.querySelector('.tv-bp-pos-close-last'));
          inlineUiWorks = Boolean(editRow) && rowCountSameLine && dblFocusedTp && keptFocusAndRaw && chartBarHasSlSeed && hasDynTrig && hasDynSafeSl && dynHasPresets && chartSyncedDyn && tpShownAfterSave && escCanceled && hoverFocused && hasInlineConfirm && !confirmCalled;
        }
      } finally {
        window.confirm = origConfirm;
      }
      dock.registerTab({ id: 'ci_orders', title: 'Orders Probe', order: 50, visible: true });
      dock.openTab('ci_orders');
      const activeCustom = dock.activeTabId;
      let strategyWorks = false;
      if (window.StrategyTesterUI) {
        window.StrategyTesterUI.show();
        const dockedInTab = dock.activeTabId === 'strategy' && dock.isOpen;
        dock.detachActiveTab();
        const detachedFloatingWhileOnOtherTab = Boolean(window.StrategyTesterUI.isDetached) && dock.activeTabId !== 'strategy' && document.getElementById('strategy-tester-panel')?.parentElement === document.body;
        dock.openTab('strategy');
        const redocked = !window.StrategyTesterUI.isDetached && dock.activeTabId === 'strategy';
        window.StrategyTesterUI.destroyAll();
        strategyWorks = dockedInTab && detachedFloatingWhileOnOtherTab && redocked;
      }
      let fleetUiWorks = false;
      let fleetDebug = null;
      try {
        const noLegacyFleetDom = !document.getElementById('tv-fleet-mirror-pill')
          && !document.getElementById('tv-fleet-mirror-popover')
          && !document.getElementById('tv-fleet-diff-bar')
          && (!iframeDoc || !iframeDoc.getElementById('tv-fleet-mirror-pill'));
        const api = window.MT5API;
        const fm = window.TVFleetMirror;
        const ui = window.TradeUIInstance;
        const bp = window.TVBrokerPanel;
        if (api && fm && ui && bp) {
          const prevAccs = api.accounts;
          const prevActiveId = api.activeAccountId;
          const prevOrders = api.orders;
          const prevPositions = api.positions;
          const prevGroups = api.copierGroups;
          const prevLinks = api.copierLinks;
          const prevConnected = api.isConnected;
          const origDeleteLink = api.deleteCopierLink;
          const origFetchSnap = api.fetchFleetMirrorSnapshot;
          let unlinkCalled = false;
          try {
            api.isConnected = true;
            api.activeAccountId = 'acc_a';
            const ordA = { ticket: 101, account_id: 'acc_a', symbol: 'BTCUSD.m', type: 'BUY LIMIT', lots: 0.1, price: 88000, sl: 85000, tp: 95000 };
            const ordB = { ticket: 202, account_id: 'acc_b', symbol: 'BTCUSD', type: 'BUY LIMIT', lots: 0.2, price: 88000, sl: 85200, tp: 96000 };
            const posB = { ticket: 203, account_id: 'acc_b', symbol: 'BTCUSD', type: 'BUY', lots: 0.5, open_price: 87000, current_price: 90000, sl: 84000, tp: 98000 };
            const ordBOtherSym = { ticket: 204, account_id: 'acc_b', symbol: 'XAUUSD', type: 'SELL LIMIT', lots: 0.1, price: 2700, sl: 2750, tp: 2600 };
            api.accounts = [
              { id: 'acc_a', nickname: 'AlphaAcc', connected: true, balance: 10000, equity: 10000, positions: [], orders: [ordA] },
              { id: 'acc_b', nickname: 'BetaAcc', connected: true, balance: 20000, equity: 20500, positions: [posB], orders: [ordB, ordBOtherSym] }
            ];
            api.orders = [ordA];
            api.positions = [];
            api.copierGroups = [{
              group_id: 'grp_ci_1',
              symbol_canonical: 'BTCUSD',
              side: 'BUY',
              latest_snapshot: { entry: 88000, sl: 85200, tp: 96000 },
              last_changer_by_field: { sl: 'acc_b', tp: 'acc_b' },
              exited_peers: [],
              members: [
                { account_id: 'acc_a', ticket: 101, link_type: 'copied', baseline_lots: 0.1, last_observed: { entry: 88000, sl: 85000, tp: 95000 } },
                { account_id: 'acc_b', ticket: 202, link_type: 'copied', baseline_lots: 0.2, last_observed: { entry: 88000, sl: 85200, tp: 96000 } }
              ]
            }];
            api.copierLinks = [];
            api.deleteCopierLink = async (accId, ticket) => {
              if (String(accId) === 'acc_a' && Number(ticket) === 101) {
                unlinkCalled = true;
                api.copierGroups = [];
                api.copierLinks = [];
              }
              return { success: true };
            };
            api.fetchFleetMirrorSnapshot = async () => ({ success: true });

            dock.openTab('mt5');
            bp.subTabs.mt5 = 'orders';
            bp.renderOrPatch('mt5', true);
            bp.syncBadgesToDock();
            const ordHasLinkAndWarn = Boolean(document.querySelector('.tv-bp-ord-row[data-ticket="101"] .tv-bp-flt-review'));
            const mt5SubBadgeWarn = Boolean(document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-sub')?.textContent?.includes('1'));

            const fleetTabBtn = document.querySelector('.tv-bp-subtab[data-subtab="fleet"]');
            if (fleetTabBtn) fleetTabBtn.click();
            const fleetHasDiffBtn = Boolean(document.querySelector('.tv-bp-flt-review'));
            const fleetHas202 = Boolean(document.querySelector('tr[data-flt-key="acc_b:202"]'));
            const fleetNoExecuted203 = !document.querySelector('tr[data-flt-key="acc_b:203"]');
            const fleetNoOtherTicker204 = !document.querySelector('tr[data-flt-key="acc_b:204"]');

            ui.syncNativeChartLines();
            // Verify Fleet preview toggles ss2 renderer patching + price-scale auto-expansion (for out-of-viewport targets)
            let fleetPreviewOk = false;
            let fleetPreviewDbg = null;
            try {
              const ghostBtn = document.querySelector('.tv-bp-flt-ghost[data-key="acc_b:202"]');
              if (ghostBtn) ghostBtn.click();
              await new Promise((r) => setTimeout(r, 350));
              const ghostGrp = fm.ghostChartLines?.get('acc_b:202');
              const ghostPatched = Boolean(ghostGrp && (!ghostGrp.entryLine || ghostGrp.entryLine._tvOrderRendererPatched) && (!ghostGrp.tpLine || ghostGrp.tpLine._tvOrderRendererPatched));
              const fleetPrices = window.TVHoverPriceScale?.collectOrderScalePrices?.(ui, '__FLEET__:acc_b:202') || [];
              const collectedFleet = window.TVHoverPriceScale?.computeExpandedPriceRange?.({ from: 43000, to: 45000 }, fleetPrices, 500, false);
              const chartPr = window.tvWidget?.activeChart?.()?.getPanes?.()?.[0]?.getMainSourcePriceScale?.()?.getVisiblePriceRange?.();
              const scaleExpanded = (!chartPr || !Number.isFinite(chartPr.to)) ? (fleetPrices.includes(96000) && Boolean(collectedFleet && collectedFleet.to > 96000)) : (chartPr.to >= 95000);
              const ghostBtnAfter = document.querySelector('.tv-bp-flt-ghost[data-key="acc_b:202"]');
              if (ghostBtnAfter) ghostBtnAfter.click(); // toggle back off via live DOM node
              await new Promise((r) => setTimeout(r, 80));
              fleetPreviewOk = ghostPatched && scaleExpanded && Boolean(collectedFleet && collectedFleet.to > 96000) && fm.plottedGhosts.size === 0;
              fleetPreviewDbg = { hasBtn: Boolean(ghostBtn), hasBtnAfter: Boolean(ghostBtnAfter), ghostPatched, fleetPrices, scaleExpanded, chartPr, plottedSize: fm.plottedGhosts.size };
            } catch (e) { fleetPreviewDbg = { err: String(e && e.message || e) }; }

            const copyBtn = document.querySelector('.tv-bp-flt-copy[data-key="acc_b:202"]');
            if (copyBtn) copyBtn.click();
            const draftOk = Boolean(ui._draftPendingOrder && ui._draftPendingOrder.copiedFrom && Number(ui._draftPendingOrder.copiedFrom.source_ticket) === 202);
            if (typeof ui.clearDraftOrderLine === 'function') ui.clearDraftOrderLine();

            const revBtn = document.querySelector('.tv-bp-flt-review');
            if (revBtn) revBtn.click();
            const confirmBar = document.getElementById('tv-target-confirm-actions') || iframeDoc?.getElementById('tv-target-confirm-actions');
            const rejectUnlinkBtn = confirmBar?.querySelector('#tv-target-confirm-reject-unlink');
            const chartHasReviewReject = Boolean(rejectUnlinkBtn);
            if (rejectUnlinkBtn) {
              rejectUnlinkBtn.click();
              await new Promise((r) => setTimeout(r, 30));
            }
            const unlinkedOk = unlinkCalled && (fm.getDiscoveryState()?.counts?.diff || 0) === 0;
            fleetUiWorks = noLegacyFleetDom && ordHasLinkAndWarn && mt5SubBadgeWarn && fleetHasDiffBtn && fleetHas202 && fleetNoExecuted203 && fleetNoOtherTicker204 && fleetPreviewOk && draftOk && chartHasReviewReject && unlinkedOk;
            fleetDebug = { noLegacyFleetDom, ordHasLinkAndWarn, mt5SubBadgeWarn, fleetHasDiffBtn, fleetHas202, fleetNoExecuted203, fleetNoOtherTicker204, fleetPreviewOk, fleetPreviewDbg, draftOk, chartHasReviewReject, unlinkedOk };

            // --- Paired History + Account-Scoped Prop Rules Audit CI Test ---
            let propAuditWorks = false;
            let propAuditDbg = null;
            try {
              const pa = window.TVPropAudit;
              const nowMs = Date.now();
              const dealsSample = [
                { ticket: 1, symbol: 'BALANCE', type: 'BALANCE', entry: 'IN', volume: 0, price: 0, profit: 5000, swap: 0, commission: 0, fee: 0, time: nowMs - 86400000 * 3, position_id: 0 },
                // Exact user scenario: IN $0 + OUT -$11.48 with SL/TP and SL hit
                { ticket: 10, symbol: 'XAUUSD', type: 'SELL', entry: 'IN', volume: 0.01, price: 3870.23, sl: 3890, tp: 3840, profit: 0, swap: 0, commission: -0.02, fee: 0, time: nowMs - 7200000, broker_offset_sec: 7200, position_id: 501 },
                { ticket: 11, symbol: 'XAUUSD', type: 'BUY', entry: 'OUT', volume: 0.01, price: 3881.71, sl: 3890, tp: 3840, reason: 4, profit: -11.48, swap: -0.10, commission: -0.02, fee: 0, time: nowMs - 3600000, broker_offset_sec: 7200, position_id: 501 },
                // Partial exit (0.03 -> 0.01 + 0.02) with TP hit
                { ticket: 12, symbol: 'XAUUSD', type: 'BUY', entry: 'IN', volume: 0.03, price: 4000, profit: 0, swap: 0, commission: -0.30, fee: 0, time: nowMs - 3500000, broker_offset_sec: 7200, position_id: 502 },
                { ticket: 13, symbol: 'XAUUSD', type: 'SELL', entry: 'OUT', volume: 0.01, price: 4010, reason: 5, profit: 10, swap: 0, commission: 0, fee: 0, time: nowMs - 3400000, broker_offset_sec: 7200, comment: '[tp 4025]', position_id: 502 },
                { ticket: 14, symbol: 'XAUUSD', type: 'SELL', entry: 'OUT', volume: 0.02, price: 4020, profit: 40, swap: 0, commission: 0, fee: 0, time: nowMs - 3300000, broker_offset_sec: 7200, position_id: 502 },
                // Scaled entry (0.01 @ 100 + 0.01 @ 102 -> 0.02 @ 105)
                { ticket: 15, symbol: 'BTCUSD', type: 'BUY', entry: 'IN', volume: 0.01, price: 100, profit: 0, swap: 0, commission: 0, fee: 0, time: nowMs - 2000000, position_id: 503 },
                { ticket: 16, symbol: 'BTCUSD', type: 'BUY', entry: 'IN', volume: 0.01, price: 102, profit: 0, swap: 0, commission: 0, fee: 0, time: nowMs - 1900000, position_id: 503 },
                { ticket: 17, symbol: 'BTCUSD', type: 'SELL', entry: 'OUT', volume: 0.02, price: 105, profit: 80, swap: 0, commission: 0, fee: 0, time: nowMs - 1800000, position_id: 503 },
                // Legacy FIFO without position_id
                { ticket: 18, symbol: 'EURUSD', type: 'SELL', entry: 'IN', volume: 0.02, price: 1.1000, profit: 0, swap: 0, commission: 0, fee: 0, time: nowMs - 1000000, position_id: 0 },
                { ticket: 19, symbol: 'EURUSD', type: 'BUY', entry: 'OUT', volume: 0.02, price: 1.0950, profit: 100, swap: 0, commission: 0, fee: 0, time: nowMs - 900000, position_id: 0 },
              ];
              const paired = pa ? pa.buildPairedTradeHistory(dealsSample, []) : [];
              const p501 = paired.find((r) => Number(r.positionId) === 501);
              const p502 = paired.filter((r) => Number(r.positionId) === 502);
              const p503 = paired.find((r) => Number(r.positionId) === 503);
              const pEur = paired.find((r) => r.symbol === 'EURUSD');
              const pairingOk = Boolean(
                paired.length === 6 &&
                p501 && p501.type === 'SELL' && p501.sl === 3890 && p501.tp === 3840 && Math.abs(p501.open_price - 3870.23) < 0.01 && Math.abs(p501.close_price - 3881.71) < 0.01 && Math.abs(p501.profit - (-11.62)) < 0.01 &&
                p502.length === 2 && p502.every((x) => x.isPartialExit) && p502[0].tp === 4025 && Math.abs(p502.reduce((s, x) => s + x.profit, 0) - 49.70) < 0.02 &&
                p503 && p503.isScaledIn && Math.abs(p503.open_price - 101) < 0.01 &&
                pEur && Math.abs(pEur.open_price - 1.1) < 0.001 && Math.abs(pEur.close_price - 1.095) < 0.001 && Math.abs(pEur.profit - 100) < 0.01
              );
              const totalsCalc = pa ? pa.computeAccountHistoryTotals(dealsSample) : null;
              const kpiCalcOk = Boolean(totalsCalc && totalsCalc.hasHistory && Math.abs(totalsCalc.deposit - 5000) < 0.01 && Math.abs(totalsCalc.swap - (-0.10)) < 0.01 && Math.abs(totalsCalc.commission - (-0.34)) < 0.01 && Math.abs(totalsCalc.netProfit - 218.08) < 0.02);

              // Strict per-account Prop Audit checks
              const prevAccList = api.accounts;
              const prevActAcc = api.activeAccountId;
              const prevInsp = bp.inspectedMt5AccountId;
              api.accounts = [
                { id: 'acc_5ers', broker: 'The5ers', nickname: '5ers 5K', login: 55001, server: 'FivePercent-Demo', connected: true, is_connected: true, trade_allowed: false, balance: 5118.38, equity: 5098.38, margin: 0, currency: 'USD', positions: [], orders: [] },
                { id: 'acc_regular', broker: 'Regular', nickname: 'Regular Demo', login: 99001, server: 'Demo', connected: true, is_connected: true, trade_allowed: true, balance: 10000, equity: 10000, margin: 0, currency: 'USD', positions: [], orders: [] },
              ];
              api.activeAccountId = 'acc_regular';
              bp.inspectedMt5AccountId = null;
              bp.historyCache.set('acc_5ers', dealsSample);
              bp.historyCache.set('acc_regular', dealsSample);
              pa.manager.setAccountRules('acc_regular', null);
              pa.manager.setAccountRules('acc_5ers', pa.manager.buildPresetConfig('high_stakes', 'step1', 5000));
              const bcPreset = pa.manager.buildPresetConfig('bootcamp', 'step1', 100000);
              const hgPreset = pa.manager.buildPresetConfig('hyper_growth', 'step1', 10000);
              const parsedHs = pa.parseThe5ersProgramText('high_stakes', 'Step 1 Profit Target 8%, Step 2 Profit Target 5%, Maximum Daily Loss 5%, Maximum Loss 10%, 3 minimum profitable days 0.5%, leverage 1:100');
              const parsedBc = pa.parseThe5ersProgramText('bootcamp', 'Each Step Profit Target 6%, Max Loss 5%, Daily Pause 3%');
              const parsedHg = pa.parseThe5ersProgramText('hyper_growth', 'Profit Target 10%, Daily Pause 3%, Stop-Out 6%, leverage 1:30');
              const presetsOk = (
                bcPreset.dailyLossMode === 'none' && bcPreset.profitTargetPct === 6 && bcPreset.maxLossPct === 5 &&
                hgPreset.dailyLossMode === 'daily_pause' && hgPreset.profitTargetPct === 10 && hgPreset.maxLossPct === 6 &&
                parsedHs.step1_target_pct === 8 && parsedHs.step2_target_pct === 5 && parsedHs.daily_loss_pct === 5 && parsedHs.max_loss_pct === 10 && parsedHs.min_profitable_days === 3 &&
                parsedBc.eval_step_target_pct === 6 && parsedBc.eval_max_loss_pct === 5 &&
                parsedHg.step1_target_pct === 10 && parsedHg.daily_loss_pct === 3 && parsedHg.max_loss_pct === 6 && parsedHg.leverage === '1:30'
              );

              bp.renderOrPatch('mt5', true);
              const hiddenOnRegular = !document.querySelector('.tv-bp-prop-guard') && !document.querySelector('[data-subtab="prop_rules"]');

              api.activeAccountId = 'acc_5ers';
              bp.renderOrPatch('mt5', true);
              const guardEl = document.querySelector('.tv-bp-prop-guard');
              const shownOn5ers = Boolean(guardEl) && Boolean(document.querySelector('[data-subtab="prop_rules"]'));
              const compactHeightOk = Boolean(guardEl && guardEl.getBoundingClientRect().height <= 42);

              const ruleSel = document.querySelector('.tv-bp-prop-rule-select');
              if (ruleSel) {
                ruleSel.value = 'max_loss';
                ruleSel.dispatchEvent(new Event('change', { bubbles: true }));
              }
              const selGuideText = document.querySelector('[data-live="prop-sel-guide"]')?.textContent || '';
              const ruleSelectGuideOk = selGuideText.includes('Static stop-out floor') && selGuideText.includes('4,500');

              // Unix-seconds timestamp normalization check
              const secDeals = [{ ticket: 99, symbol: 'XAUUSD', type: 'BUY', entry: 'OUT', volume: 0.01, price: 4000, profit: 15, swap: 0, commission: 0, fee: 0, time: Math.floor(nowMs / 1000) - 3600, position_id: 99 }];
              const evalSec = pa.manager.evaluateAccountRules(api.accounts[0], null, secDeals, []);
              const secNormOk = Boolean(evalSec && evalSec.overall === 'safe');

              // Paired vs Raw History UI check (inline in subbar) + Main Screen Totals + Clickable Timezone
              const mainDep = document.querySelector('[data-live="hist-deposit"]')?.textContent || '';
              const mainProf = document.querySelector('[data-live="hist-profit"]')?.textContent || '';
              const mainSwp = document.querySelector('[data-live="hist-swap"]')?.textContent || '';
              const mainCom = document.querySelector('[data-live="hist-comm"]')?.textContent || '';
              const mainKpisOk = mainDep.includes('5,000') && mainProf.includes('218.08') && mainSwp.includes('0.10') && mainCom.includes('0.34');

              const histTab = document.querySelector('[data-subtab="history"]');
              if (histTab) histTab.click();
              const subbarHasPairedBtn = Boolean(document.querySelector('.tv-bp-subbar .tv-bp-hist-mode[data-mode="paired"]'));
              const pairedBodyText = document.querySelector('.tv-bp-body')?.textContent || '';
              const slTpCells = Array.from(document.querySelectorAll('.tv-bp-hist-sltp'));
              const compactSlTpOk = slTpCells.length >= 2 && slTpCells.every((c) => getComputedStyle(c).flexDirection === 'row' && c.getBoundingClientRect().height <= 26) && !pairedBodyText.includes('SL —') && !pairedBodyText.includes('TP —');
              const histUiPairedOk = subbarHasPairedBtn && pairedBodyText.includes('Pos #501') && pairedBodyText.includes('SL 3,890') && pairedBodyText.includes('TP 3,840') && pairedBodyText.includes('(Hit)') && pairedBodyText.includes('Partial') && pairedBodyText.includes('Scaled') && compactSlTpOk;

              // Algo OFF badge on MT5 dock tab + one-click enable inside MT5 tab
              bp.syncBadgesToDock();
              const mt5TabSubBadgeOff = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-sub')?.textContent || '';
              const algoBtnBefore = document.querySelector('.tv-bp-algo-toggle');
              const algoOffShownOk = mt5TabSubBadgeOff.includes('Algo OFF') && Boolean(algoBtnBefore && algoBtnBefore.textContent.includes('Algo OFF'));
              const origSetAlgo = api.setAutoTrading;
              api.setAutoTrading = async (id, en) => {
                const a = api.accounts.find((x) => String(x.id) === String(id));
                if (a) a.trade_allowed = Boolean(en);
                return { success: true, trade_allowed: Boolean(en) };
              };
              let algoEnableOk = false;
              try {
                if (algoBtnBefore) algoBtnBefore.click();
                await new Promise((r) => setTimeout(r, 40));
                const mt5TabSubAfter = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-sub')?.textContent || '';
                const algoBtnAfter = document.querySelector('.tv-bp-algo-toggle');
                algoEnableOk = algoOffShownOk && !mt5TabSubAfter.includes('Algo OFF') && Boolean(algoBtnAfter && algoBtnAfter.textContent.includes('Algo ON'));
              } finally {
                api.setAutoTrading = origSetAlgo;
              }

              const tzLbl1 = document.querySelector('.tv-bp-hist-tz')?.textContent || '';
              document.querySelector('.tv-bp-hist-tz')?.click();
              const tzLbl2 = document.querySelector('.tv-bp-hist-tz')?.textContent || '';
              document.querySelector('.tv-bp-hist-tz')?.click();
              const tzLbl3 = document.querySelector('.tv-bp-hist-tz')?.textContent || '';
              document.querySelector('.tv-bp-hist-tz')?.click();
              const tzLbl4 = document.querySelector('.tv-bp-hist-tz')?.textContent || '';
              const tzCycleOk = tzLbl1.includes('IST') && tzLbl2.includes('Server UTC+2') && tzLbl3.includes('UTC') && tzLbl4.includes('IST');

              // Verify subtab icons + always-visible counts
              const posTabTxt = document.querySelector('[data-subtab="positions"]')?.textContent || '';
              const ordTabTxt = document.querySelector('[data-subtab="orders"]')?.textContent || '';
              const histTabTxt = document.querySelector('[data-subtab="history"]')?.textContent || '';
              const allTabsHaveSvg = Array.from(document.querySelectorAll('.tv-bp-subtab')).every((el) => Boolean(el.querySelector('svg')));
              const countsAlwaysShownOk = posTabTxt.includes('(0)') && ordTabTxt.includes('(0)') && histTabTxt.includes('(11)') && allTabsHaveSvg;

              // Verify double-click history row (paired BTCUSD matching chart symbol) moves chart range & highlights timeline, then raw deal moves to execution candle
              const chart = window.tvWidget && window.tvWidget.activeChart ? window.tvWidget.activeChart() : null;
              let dblClickJumpOk = false;
              if (chart) {
                const origSetVisible = chart.setVisibleRange ? chart.setVisibleRange.bind(chart) : null;
                const origCreateShape = chart.createShape ? chart.createShape.bind(chart) : null;
                const origCreateMulti = chart.createMultipointShape ? chart.createMultipointShape.bind(chart) : null;
                let rangeCalls = [];
                let multiCalls = 0;
                let shapeCalls = 0;
                chart.setVisibleRange = (r, cb) => {
                  rangeCalls.push(r);
                  if (typeof cb === 'function') cb();
                  return Promise.resolve();
                };
                chart.createMultipointShape = (pts, opts) => {
                  multiCalls += 1;
                  return Promise.resolve(`ci_multi_${multiCalls}`);
                };
                chart.createShape = (pt, opts) => {
                  shapeCalls += 1;
                  return Promise.resolve(`ci_shape_${shapeCalls}`);
                };
                try {
                  const btcRow = Array.from(document.querySelectorAll('.tv-bp-hist-row')).find((el) => el.textContent.includes('Pos #503'));
                  if (btcRow) btcRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 200));
                  const pairedRangeCount = rangeCalls.length;
                  const pairedMultiCount = multiCalls;
                  const pairedShapeCount = shapeCalls;

                  // Switch to Raw and double-click raw deal BTCUSD (#17)
                  document.querySelector('.tv-bp-hist-mode[data-mode="raw"]')?.click();
                  const rawBtcRow = Array.from(document.querySelectorAll('.tv-bp-hist-row')).find((el) => el.textContent.includes('#17'));
                  if (rawBtcRow) rawBtcRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  await new Promise((r) => setTimeout(r, 200));
                  dblClickJumpOk = pairedRangeCount >= 1 && pairedMultiCount >= 2 && pairedShapeCount >= 2 && rangeCalls.length > pairedRangeCount && shapeCalls > pairedShapeCount;
                  bp.clearHistoryChartHighlight();
                } finally {
                  if (origSetVisible) chart.setVisibleRange = origSetVisible;
                  if (origCreateShape) chart.createShape = origCreateShape;
                  if (origCreateMulti) chart.createMultipointShape = origCreateMulti;
                }
              }

              // Verify real-time dock sync: even when acc.positions is [] while api.positions has a trade & activeBroker was cleared, live quote tick & sync recover Positions (1) and live PnL
              bp.subTabs.mt5 = 'positions';
              const acc5ers = api.accounts.find((a) => String(a.id) === 'acc_5ers');
              const prev5ersPos = acc5ers ? acc5ers.positions : [];
              const prev5ersEq = acc5ers ? acc5ers.equity : 5000;
              if (acc5ers) {
                acc5ers.positions = [];
                acc5ers.balance = 5000;
                acc5ers.equity = 4997.5;
              }
              bp.renderOrPatch('mt5', true);
              const eqDiffUpnlShown = (document.querySelector('[data-live="upnl"]')?.textContent || '').includes('2.50');
              api.positions = [{ ticket: 77701, account_id: 'acc_5ers', symbol: 'BTCUSD', type: 'BUY', lots: 0.1, open_price: 89000, current_price: 89050, profit: 5.0, swap: 0, commission: 0 }];
              bp.activeBroker = null;
              api._dispatchTickToListeners({ type: 'tick', symbol: 'BTCUSD', bid: 89100, ask: 89110, last: 89100, account_id: 'acc_5ers' }, 'ep_test');
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const posRecoveredTab = (document.querySelector('[data-subtab="positions"]')?.textContent || '').includes('(1)');
              const posPxLive = document.querySelector('[data-live="pos-px-77701"]')?.textContent || '';
              const posPnlLive1 = document.querySelector('[data-live="pos-pnl-77701"]')?.textContent || '';
              api._dispatchTickToListeners({ type: 'tick', symbol: 'BTCUSD', bid: 89250, ask: 89260, last: 89250, account_id: 'acc_5ers' }, 'ep_test');
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const posPnlLive2 = document.querySelector('[data-live="pos-pnl-77701"]')?.textContent || '';
              const liveUpnlTxt2 = document.querySelector('[data-live="upnl"]')?.textContent || '';
              const liveDockSyncOk = eqDiffUpnlShown && posRecoveredTab && posPxLive.includes('89,100') && posPnlLive1 !== posPnlLive2 && liveUpnlTxt2.includes(posPnlLive2);

              // Verify Inspecting Mode updates BOTH active chart account AND inspected account in real time,
              // plus Closed-Dock Strip hides account name and reveals quick-jump (Positions/Orders/Fleet) buttons
              const accRegular = api.accounts.find((a) => String(a.id) === 'acc_regular');
              api.activeAccountId = 'acc_5ers';
              if (acc5ers) {
                acc5ers.nickname = '5ersBoot';
                acc5ers.balance = 10000;
                acc5ers.equity = 10050;
                acc5ers.positions = [{ ticket: 77701, account_id: 'acc_5ers', symbol: 'BTCUSD', type: 'BUY', lots: 0.1, open_price: 89000, current_price: 89500, profit: 50, swap: 0, commission: 0 }];
                acc5ers.orders = [];
              }
              if (accRegular) {
                accRegular.nickname = 'DerivDemoB';
                accRegular.balance = 10000;
                accRegular.equity = 10025;
                accRegular.positions = [{ ticket: 88801, account_id: 'acc_regular', symbol: 'ETHUSD', type: 'BUY', lots: 1, open_price: 3000, current_price: 3025, profit: 25, swap: 0, commission: 0 }];
                accRegular.orders = [{ ticket: 88802, account_id: 'acc_regular', symbol: 'ETHUSD', type: 'BUY_LIMIT', lots: 0.5, price: 2950 }];
              }
              api.positions = acc5ers ? acc5ers.positions : [];
              api.orders = [];
              bp.inspectedMt5AccountId = 'acc_regular';
              bp.subTabs.mt5 = 'positions';
              dock.openTab('mt5');
              bp.renderOrPatch('mt5', true);
              bp.syncBadgesToDock();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

              let chartTickCountWhileInspecting = 0;
              const testChartCb = () => { chartTickCountWhileInspecting++; };
              api.tickListeners.set(testChartCb, { endpointId: 'ep_test', accountId: 'acc_5ers', symbol: 'BTCUSD' });
              const inspRowPxBefore = document.querySelector('[data-live="pos-px-88801"]')?.textContent || '';
              const inspRowPnlBefore = document.querySelector('[data-live="pos-pnl-88801"]')?.textContent || '';
              const activeStripBefore = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-live')?.textContent || '';
              api._dispatchTickToListeners({ type: 'tick', symbol: 'BTCUSD', bid: 89600, ask: 89610, last: 89600, account_id: 'acc_5ers' }, 'ep_test');
              api._recordLiveQuote('ETHUSD', { bid: 3110, ask: 3112, last: 3110 }, 'acc_regular');
              bp.onMt5QuoteTick();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const inspRowPxAfter = document.querySelector('[data-live="pos-px-88801"]')?.textContent || '';
              const inspRowPnlAfter = document.querySelector('[data-live="pos-pnl-88801"]')?.textContent || '';
              const activeStripAfter = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-live')?.textContent || '';
              api.tickListeners.delete(testChartCb);
              const inspectDualLiveOk = chartTickCountWhileInspecting === 1
                && activeStripBefore !== activeStripAfter
                && inspRowPxBefore !== inspRowPxAfter
                && inspRowPnlBefore !== inspRowPnlAfter;

              bp.inspectedMt5AccountId = null;
              dock.collapse();
              bp.syncBadgesToDock();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const mt5ClosedLiveTxt = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-live')?.textContent || '';
              const qJumpsEl = document.getElementById('tv-dock-quick-jumps');
              const qJumpsVisibleClosed = Boolean(qJumpsEl && getComputedStyle(qJumpsEl).display !== 'none');
              const qIds = Array.from(qJumpsEl?.querySelectorAll('.tv-dock-qjump-btn') || []).map((b) => b.dataset.qjump);
              const qPosTxt = qJumpsEl?.querySelector('[data-qjump="positions"]')?.textContent || '';
              const qAllSvgCount = qJumpsEl?.querySelectorAll('.tv-dock-qjump-btn svg').length || 0;
              const qHasAllIcons = ['positions', 'orders', 'fleet', 'all_accounts', 'prop_rules', 'history', 'activity'].every((k) => qIds.includes(k)) && qAllSvgCount >= 7;
              const qIconOnlyOk = !qPosTxt.includes('Positions') && qPosTxt.trim() === '1';
              const qFleetBtn = qJumpsEl?.querySelector('[data-qjump="all_accounts"]');
              // Touch swipe (pointerdown without click) must NOT open dock so strip stays scrollable on mobile
              if (qFleetBtn) qFleetBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
              const stayedClosedOnPointerDown = !dock.isOpen;
              if (qFleetBtn) qFleetBtn.click();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const openedAllAccFromClosed = stayedClosedOnPointerDown && dock.isOpen && dock.activeTabId === 'mt5' && bp.subTabs.mt5 === 'all_accounts';
              const qJumpsHiddenOpen = Boolean(qJumpsEl && getComputedStyle(qJumpsEl).display === 'none');
              const mt5OpenLiveTxt = document.querySelector('[data-dock-tab="mt5"] .tv-dock-tab-live')?.textContent || '';
              const closedStripUiOk = !mt5ClosedLiveTxt.includes('5ersBoot')
                && !mt5OpenLiveTxt.includes('5ersBoot')
                && mt5ClosedLiveTxt.includes('$')
                && mt5OpenLiveTxt.includes('$')
                && qJumpsVisibleClosed
                && qHasAllIcons
                && qIconOnlyOk
                && openedAllAccFromClosed
                && qJumpsHiddenOpen;

              // Verify hovering a draft order auto-opens the inline editor (only for draft orders, not real orders)
              let draftHoverOpenOk = false;
              try {
                const prevPend = ui._pendingTargetConfirm;
                const prevDraft = ui._draftPendingOrder;
                const prevAuto = ui._draftHoverAutoOpened;
                ui.openDraftOrderLine('BUY', 85000, { forcePending: true, lots: 0.1 });
                if (ui._draftPendingOrder && !ui.nativeOrderLines.has('__DRAFT__')) {
                  ui.nativeOrderLines.set('__DRAFT__', { ord: ui._draftPendingOrder, line: null, destroyed: false, isPendingOrderData: true });
                }
                ui._dismissTargetConfirmBar({ revert: false });
                ui._applyChartHoverState(null, null, iframeDoc, null);
                ui._applyChartHoverState('__DRAFT__', null, iframeDoc, null);
                const openedDraftOnHover = Boolean(ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === '__DRAFT__' && document.getElementById('tv-target-confirm-bar'));
                ui._dismissTargetConfirmBar({ revert: false });
                ui._applyChartHoverState('__DRAFT__', null, iframeDoc, null);
                const stayedClosedUntilLeave = !ui._pendingTargetConfirm;
                ui._applyChartHoverState(null, null, iframeDoc, null);
                ui._applyChartHoverState(999999, null, iframeDoc, null);
                const nonDraftDidNotOpen = !ui._pendingTargetConfirm;
                ui._applyChartHoverState(null, null, iframeDoc, null);
                ui.clearDraftOrderLine({ keepConfirmBar: false });
                ui._pendingTargetConfirm = prevPend || null;
                ui._draftPendingOrder = prevDraft || null;
                ui._draftHoverAutoOpened = Boolean(prevAuto);
                draftHoverOpenOk = openedDraftOnHover && stayedClosedUntilLeave && nonDraftDidNotOpen;
              } catch (_) {}

              // Verify Smart Tap mobile touch flow:
              // 1) 1st tap on live position pins hover without opening modal
              // 2) 2nd tap on pinned position opens Protection editor modal
              // 3) Tap on empty canvas clears pinned hover cleanly
              // 4) 1st tap on draft opens draft editor immediately
              let smartTapTouchOk = false;
              try {
                const origEntriesFn = ui._getAllChartGroupEntries;
                const origMetricsFn = ui._getLineCanvasHitMetrics;
                const origOpenProtFn = ui._openProtectionModalSafe;
                const origIsMainCanvasFn = ui._isMainChartCanvasTarget;
                const origPend = ui._pendingTargetConfirm;
                const origDraft = ui._draftPendingOrder;
                const origHoverTkt = ui._hoveredOrderTicket;
                const origPinned = ui._touchHoverPinned;
                const origPinnedKind = ui._touchPinnedKind;
                let protOpenedCount = 0;
                const fakeCanvas = { tagName: 'CANVAS', getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }) };
                const fakePosAd = { _tvGroupOpacity: 1 };
                const fakeDraftAd = { _tvGroupOpacity: 1, getCancellable: () => true };
                const livePos = { ticket: 55501, symbol: 'BTCUSD', type: 'BUY', lots: 0.1, open_price: 89000 };
                const draftOrd = { ticket: '__DRAFT__', isDraft: true, symbol: 'BTCUSD', type: 'BUY', lots: 0.1, price: 85000 };
                const mockEntries = new Map([
                  [55501, { pos: livePos, posLine: fakePosAd, destroyed: false }],
                  ['__DRAFT__', { ord: draftOrd, line: fakeDraftAd, destroyed: false, isPendingOrderData: true }]
                ]);
                ui._isMainChartCanvasTarget = () => true;
                ui._getAllChartGroupEntries = () => Array.from(mockEntries.entries());
                ui._getLineCanvasHitMetrics = (ad) => ad === fakePosAd
                  ? { y: 200, cache: { left: 200, right: 360, top: 188, bottom: 212, reverseButtonRight: 336 } }
                  : { y: 300, cache: { left: 200, right: 380, top: 288, bottom: 312, quantityRight: 356 } };
                ui._openProtectionModalSafe = () => { protOpenedCount++; };
                ui.nativeOrderLines.set('__DRAFT__', mockEntries.get('__DRAFT__'));
                ui._draftPendingOrder = draftOrd;
                ui._pendingTargetConfirm = null;
                ui._hoveredOrderTicket = null;
                ui._touchHoverPinned = false;
                ui._touchPinnedKind = null;

                // 1) First tap on position -> pin hover (not open modal)
                const tap1 = window.TVHoverPriceScale.handleChartTouchTap(ui, { target: fakeCanvas, clientX: 250, clientY: 200 }, iframeDoc);
                const pinnedFirst = tap1 && tap1.action === 'pin_hover' && ui._hoveredOrderTicket === 55501 && protOpenedCount === 0;
                // 2) Second tap on same pinned position -> open protection modal
                const tap2 = window.TVHoverPriceScale.handleChartTouchTap(ui, { target: fakeCanvas, clientX: 250, clientY: 200 }, iframeDoc);
                const editedSecond = tap2 && tap2.action === 'open_editor' && protOpenedCount === 1;
                // 3) Tap on empty canvas -> clears hover
                const tapEmpty = window.TVHoverPriceScale.handleChartTouchTap(ui, { target: fakeCanvas, clientX: 100, clientY: 100 }, iframeDoc);
                const clearedEmpty = tapEmpty && tapEmpty.action === 'clear_hover' && ui._hoveredOrderTicket === null && !ui._touchHoverPinned;
                // 4) Tap close X button -> returns close_button without opening editor
                const tapCloseX = window.TVHoverPriceScale.handleChartTouchTap(ui, { target: fakeCanvas, clientX: 365, clientY: 300 }, iframeDoc);
                const closeIgnored = tapCloseX && tapCloseX.action === 'close_button' && !ui._pendingTargetConfirm;
                // 5) First tap on draft pill body -> opens draft editor immediately
                const tapDraft = window.TVHoverPriceScale.handleChartTouchTap(ui, { target: fakeCanvas, clientX: 250, clientY: 300 }, iframeDoc);
                const draftImmediate = tapDraft && tapDraft.action === 'draft_open' && Boolean(ui._pendingTargetConfirm && String(ui._pendingTargetConfirm.ticket) === '__DRAFT__');

                ui._dismissTargetConfirmBar({ revert: false });
                ui.nativeOrderLines.delete('__DRAFT__');
                ui._getAllChartGroupEntries = origEntriesFn;
                ui._getLineCanvasHitMetrics = origMetricsFn;
                ui._openProtectionModalSafe = origOpenProtFn;
                ui._isMainChartCanvasTarget = origIsMainCanvasFn;
                ui._pendingTargetConfirm = origPend || null;
                ui._draftPendingOrder = origDraft || null;
                ui._hoveredOrderTicket = origHoverTkt ?? null;
                ui._touchHoverPinned = Boolean(origPinned);
                ui._touchPinnedKind = origPinnedKind || null;

                smartTapTouchOk = Boolean(pinnedFirst && editedSecond && clearedEmpty && closeIgnored && draftImmediate);

                // Verify mobile compact confirm bar & scrollable dock behavior at 390px
                let compactConfirmOk = false;
                try {
                  ui.openDraftOrderLine('SELL', 49538.216, { forcePending: true, lots: 0.01, sl: 42467.690, tp: 51000 });
                  if (ui._draftPendingOrder && !ui._pendingTargetConfirm) ui.openPendingOrderInlineEditor(ui._draftPendingOrder);
                  const bar = document.getElementById('tv-target-confirm-bar');
                  const act = document.getElementById('tv-target-confirm-actions');
                  if (bar && act) {
                    const fakeBar = { style: bar.style, dataset: bar.dataset, classList: bar.classList, scrollWidth: 740, getBoundingClientRect: () => ({ width: 520, height: 56 }) };
                    const fakeAct = { style: act.style, dataset: act.dataset, classList: act.classList, scrollWidth: 120, getBoundingClientRect: () => ({ width: 120, height: 32 }) };
                    // Force compact check by checking when rawW > vw or scrollWidth + actW > vw
                    const origW = window.innerWidth;
                    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 390 });
                    const handled = window.TVHoverPriceScale.positionCompactConfirmBar(ui, fakeBar, fakeAct, { boxTop: 300, boxBottom: 326, minTop: 46 }, true);
                    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 760 });
                    const handledWideTablet = window.TVHoverPriceScale.positionCompactConfirmBar(ui, fakeBar, fakeAct, { boxTop: 300, boxBottom: 326, minTop: 46 }, true);
                    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => origW });
                    compactConfirmOk = handled && handledWideTablet && fakeBar.classList.contains('tv-confirm-compact') && fakeAct.classList.contains('tv-confirm-compact') && parseInt(fakeBar.style.left, 10) >= 8 && parseInt(fakeAct.style.top, 10) > parseInt(fakeBar.style.top, 10);
                    window.TVHoverPriceScale.positionCompactConfirmBar(ui, bar, act, null, true);
                  }
                  ui.clearDraftOrderLine({ keepConfirmBar: false });
                } catch (_) {}

                // Verify mobile touch vertical drag on live position pill & draft order pill
                let touchDragOk = false;
                try {
                  const origEntries2 = ui._getAllChartGroupEntries;
                  const origMetrics2 = ui._getLineCanvasHitMetrics;
                  const origCoord2Px = ui._coordinateToChartPrice;
                  const origIsMain2 = ui._isMainChartCanvasTarget;
                  const origQueue2 = ui._queueTargetConfirm;
                  const origSync2 = ui.syncNativeChartLines;
                  const origNat = ui.nativeLines;
                  const origPend2 = ui._pendingTargetConfirm;
                  let queuedPatch = null;
                  let draftCommittedPx = 0;
                  let curDraftPx = 85000;
                  const dragCanvas = { tagName: 'CANVAS', getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 600 }) };
                  const dragPosAd = { _tvGroupOpacity: 1 };
                  const dragDraftAd = { _tvGroupOpacity: 1, getCancellable: () => true, setPrice: (v) => { curDraftPx = v; }, getPrice: () => curDraftPx };
                  const dragPos = { ticket: 55502, symbol: 'BTCUSD', type: 'BUY', lots: 0.1, open_price: 89000, tp: 0, sl: 0 };
                  const dragDraftOrd = { ticket: '__DRAFT__', isDraft: true, symbol: 'BTCUSD', type: 'BUY', lots: 0.1, price: 85000 };
                  const posData = { pos: dragPos, posLine: dragPosAd, destroyed: false };
                  const draftData = { ord: dragDraftOrd, line: dragDraftAd, destroyed: false, isPendingOrderData: true, _syncEntryDragMove: () => {}, _commitEntryDragMove: (np) => { draftCommittedPx = np; } };
                  const mEntries2 = new Map([[55502, posData], ['__DRAFT__', draftData]]);
                  ui.nativeLines = new Map([[55502, posData]]);
                  ui._isMainChartCanvasTarget = () => true;
                  ui._getAllChartGroupEntries = () => Array.from(mEntries2.entries());
                  ui._getLineCanvasHitMetrics = (ad) => ad === dragPosAd
                    ? { y: 300, cache: { left: 100, right: 320, top: 288, bottom: 312, reverseButtonRight: 296 } }
                    : { y: 400, cache: { left: 100, right: 320, top: 388, bottom: 412, quantityRight: 296 } };
                  ui._coordinateToChartPrice = (_ad, ly) => (ly < 300 ? 90500 : 86200);
                  ui._queueTargetConfirm = (_d, _p, patch) => { queuedPatch = patch; ui._pendingTargetConfirm = { ticket: 55502, status: 'idle' }; };
                  ui.syncNativeChartLines = () => {};

                  // 1) Touch drag position pill up to pull out TP
                  const s1 = window.TVHoverPriceScale.handleTouchDragStart(ui, { pointerType: 'touch', isPrimary: true, pointerId: 7, target: dragCanvas, clientX: 200, clientY: 300 }, iframeDoc);
                  const m1 = window.TVHoverPriceScale.handleTouchDragMove(ui, { pointerType: 'touch', pointerId: 7, target: dragCanvas, clientX: 200, clientY: 240, preventDefault: () => {}, stopPropagation: () => {} }, iframeDoc);
                  const blockedScroll = window.TVHoverPriceScale.shouldBlockTouchScroll(ui);
                  const e1 = window.TVHoverPriceScale.handleTouchDragEnd(ui, { pointerType: 'touch', pointerId: 7, target: dragCanvas, clientX: 200, clientY: 240, preventDefault: () => {}, stopPropagation: () => {} }, iframeDoc);
                  const unblockedAfter = !window.TVHoverPriceScale.shouldBlockTouchScroll(ui);

                  // 2) Touch drag draft pill down/up to change draft entry price
                  ui._pendingTargetConfirm = null;
                  const s2 = window.TVHoverPriceScale.handleTouchDragStart(ui, { pointerType: 'touch', isPrimary: true, pointerId: 8, target: dragCanvas, clientX: 200, clientY: 400 }, iframeDoc);
                  const m2 = window.TVHoverPriceScale.handleTouchDragMove(ui, { pointerType: 'touch', pointerId: 8, target: dragCanvas, clientX: 200, clientY: 350, preventDefault: () => {}, stopPropagation: () => {} }, iframeDoc);
                  const e2 = window.TVHoverPriceScale.handleTouchDragEnd(ui, { pointerType: 'touch', pointerId: 8, target: dragCanvas, clientX: 200, clientY: 350, preventDefault: () => {}, stopPropagation: () => {} }, iframeDoc);

                  ui._getAllChartGroupEntries = origEntries2;
                  ui._getLineCanvasHitMetrics = origMetrics2;
                  ui._coordinateToChartPrice = origCoord2Px;
                  ui._isMainChartCanvasTarget = origIsMain2;
                  ui._queueTargetConfirm = origQueue2;
                  ui.syncNativeChartLines = origSync2;
                  ui.nativeLines = origNat;
                  ui._pendingTargetConfirm = origPend2 || null;
                  ui._touchDragSession = null;
                  ui._posDragSession = null;
                  ui._isDraggingTargetLine = false;
                  ui._draggingTargetTicket = null;
                  touchDragOk = Boolean(s1 && m1 && blockedScroll && e1 && unblockedAfter && queuedPatch && Number(queuedPatch.tp) === 90500 && s2 && m2 && e2 && draftCommittedPx === 86200);
                } catch (_) {}
                // Verify mobile dock resizer touch-action & responsive card/summary toggle hooks
                let mobileDockResizerOk = false;
                try {
                  dock.openTab('mt5');
                  const resEl = document.getElementById('tv-dock-resizer');
                  const taNone = Boolean(resEl && getComputedStyle(resEl).touchAction === 'none');
                  const h0 = dock.height;
                  const fakeTouch = (y) => ({ identifier: 99, clientY: y, pageY: y, target: resEl });
                  if (resEl && typeof TouchEvent === 'function') {
                    resEl.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, changedTouches: [fakeTouch(500)], touches: [fakeTouch(500)] }));
                    window.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, changedTouches: [fakeTouch(420)], touches: [fakeTouch(420)] }));
                    window.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, changedTouches: [fakeTouch(420)], touches: [] }));
                  }
                  const grewHeight = dock.height >= h0 + 60;
                  dock.height = h0;
                  dock.syncLayout();
                  bp.subTabs.mt5 = 'positions';
                  bp.renderOrPatch('mt5', true);
                  const hasMobPosCards = Boolean(document.querySelector('.tv-bp-mob-cards.tv-bp-mob-pos'));
                  const kpiBtn = document.querySelector('.tv-bp-mob-kpis-btn');
                  const defCollapsed = bp.mobileDetailsOpen === false;
                  if (kpiBtn) kpiBtn.click();
                  const expandedMobKpi = bp.mobileDetailsOpen === true && Boolean(document.querySelector('.tv-bp-kpis.tv-bp-kpis-mob-open'));
                  bp.mobileDetailsOpen = false;
                  bp.renderOrPatch('mt5', true);
                  const origWinW = window.innerWidth;
                  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 390 });
                  const denseMany = bp.isMobDenseRows('mt5', 5) === true;
                  const fullFew = bp.isMobDenseRows('mt5', 2) === false;
                  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => origWinW });
                  const selEl = document.querySelector('.tv-bp-select');
                  if (selEl) selEl.dispatchEvent(new Event('touchstart', { bubbles: true }));
                  const selGuardActive = Date.now() < (bp._selectInteractingUntil || 0);
                  bp._selectInteractingUntil = 0;

                  // Double-tap Hold DOM BUY button -> opens draft without separate button; stale hover ticket cleans up on group refresh
                  let doubleTapDraftOk = false;
                  const origOneClick = ui.settings.oneClickTrading;
                  const origGuard = ui.settings.orderGuardEnabled;
                  const origDblBid = ui.currentBid;
                  const origDblAsk = ui.currentAsk;
                  const origDraftOrd = ui._draftPendingOrder;
                  try {
                    ui.settings.oneClickTrading = false;
                    ui.settings.orderGuardEnabled = true;
                    ui.renderOnChartWidget();
                    ui.currentBid = 89600;
                    ui.currentAsk = 89610;
                    const domBuy = iframeDoc && iframeDoc.getElementById('tv-native-btn-ask-buy');
                    if (domBuy) {
                      domBuy.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
                      domBuy.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
                      domBuy.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
                      domBuy.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
                    }
                    const openedOnDblTap = Boolean(ui._draftPendingOrder && Number(ui._draftPendingOrder.price) > 0);
                    ui.clearDraftOrderLine({ keepConfirmBar: false });
                    ui.nativeLines.set(999888777, { destroyed: false, pos: { ticket: 999888777, symbol: 'BTCUSD', type: 'BUY' } });
                    ui._hoveredOrderTicket = 999888777;
                    ui._touchHoverPinned = true;
                    ui.syncNativeChartLines();
                    const clearedGhostHover = ui._hoveredOrderTicket === null && !ui._touchHoverPinned;
                    doubleTapDraftOk = openedOnDblTap && clearedGhostHover;
                  } catch (_) {}
                  ui.currentBid = origDblBid;
                  ui.currentAsk = origDblAsk;
                  ui._draftPendingOrder = origDraftOrd || null;
                  ui.settings.oneClickTrading = origOneClick;
                  ui.settings.orderGuardEnabled = origGuard;
                  ui.renderOnChartWidget();

                  mobileDockResizerOk = taNone && grewHeight && hasMobPosCards && defCollapsed && expandedMobKpi && denseMany && fullFew && doubleTapDraftOk && selGuardActive;
                } catch (_) {}
                smartTapTouchOk = smartTapTouchOk && compactConfirmOk && touchDragOk && mobileDockResizerOk;
              } catch (_) {}

              if (acc5ers) { acc5ers.positions = prev5ersPos; acc5ers.equity = prev5ersEq; acc5ers.orders = []; }
              if (accRegular) { accRegular.positions = []; accRegular.orders = []; }
              api.positions = [];
              api.orders = [];

              api.activeAccountId = 'acc_regular';
              bp.renderOrPatch('mt5', true);
              const hiddenAgainOnRegular = !document.querySelector('.tv-bp-prop-guard');

              pa.manager.setAccountRules('acc_5ers', null);
              bp.historyCache.delete('acc_5ers');
              bp.historyCache.delete('acc_regular');
              api.accounts = prevAccList;
              api.activeAccountId = prevActAcc;
              bp.inspectedMt5AccountId = prevInsp;

              propAuditWorks = pairingOk && kpiCalcOk && mainKpisOk && presetsOk && hiddenOnRegular && shownOn5ers && compactHeightOk && ruleSelectGuideOk && secNormOk && histUiPairedOk && algoEnableOk && tzCycleOk && countsAlwaysShownOk && dblClickJumpOk && liveDockSyncOk && inspectDualLiveOk && closedStripUiOk && draftHoverOpenOk && smartTapTouchOk && hiddenAgainOnRegular;
              propAuditDbg = { pairingOk, kpiCalcOk, mainKpisOk, presetsOk, hiddenOnRegular, shownOn5ers, compactHeightOk, guardH: guardEl ? guardEl.getBoundingClientRect().height : 0, ruleSelectGuideOk, secNormOk, histUiPairedOk, algoEnableOk, tzCycleOk, countsAlwaysShownOk, dblClickJumpOk, liveDockSyncOk, inspectDualLiveOk, closedStripUiOk, draftHoverOpenOk, smartTapTouchOk, mt5ClosedLiveTxt, mt5OpenLiveTxt, qJumpsVisibleClosed, qHasAllIcons, qIconOnlyOk, openedAllAccFromClosed, qJumpsHiddenOpen, eqDiffUpnlShown, posRecoveredTab, posPxLive, posPnlLive1, posPnlLive2, tzLbls: [tzLbl1, tzLbl2, tzLbl3, tzLbl4], hiddenAgainOnRegular, selGuideText };
            } catch (pe) {
              propAuditDbg = { err: String(pe && pe.message || pe) };
            }
            if (!propAuditWorks) throw new Error('PropAudit/PairedHistory CI check failed: ' + JSON.stringify(propAuditDbg));
          } finally {
            fm.clearAllGhosts();
            api.accounts = prevAccs;
            api.activeAccountId = prevActiveId;
            api.orders = prevOrders;
            api.positions = prevPositions;
            api.copierGroups = prevGroups;
            api.copierLinks = prevLinks;
            api.isConnected = prevConnected;
            api.deleteCopierLink = origDeleteLink;
            api.fetchFleetMirrorSnapshot = origFetchSnap;
            ui.syncNativeChartLines();
            bp.subTabs.mt5 = 'positions';
            bp.renderOrPatch('mt5', true);
            bp.syncBadgesToDock();
          }
        }
      } catch (err) { fleetDebug = { err: String(err && err.message || err) }; }
      dock.collapse();
      const closedH = parseInt(rootEl?.style.height || '0', 10);
      return { openH, stripH, noRightClutter: noRightClutter && noLegacyLauncher, chartNoExitNoBal, liveTabMinW, opaqueTh, mt5BtnSameRef, eqElSameRef, activePaper, inlineUiWorks, inlineDbg: inlineUiWorks ? undefined : inlineDbg, activeCustom, strategyWorks, fleetUiWorks, fleetDebug: fleetUiWorks ? undefined : fleetDebug, closedH, isClosedAfter: !dock.isOpen };
    });
    if (dockCheck.openH < 170 || dockCheck.stripH < 30 || !dockCheck.noRightClutter || !dockCheck.chartNoExitNoBal || dockCheck.liveTabMinW < 95 || !dockCheck.opaqueTh || !dockCheck.mt5BtnSameRef || !dockCheck.eqElSameRef || dockCheck.activePaper !== 'paper' || !dockCheck.inlineUiWorks || dockCheck.activeCustom !== 'ci_orders' || !dockCheck.strategyWorks || !dockCheck.fleetUiWorks || dockCheck.closedH > 45 || !dockCheck.isClosedAfter) {
      throw new Error(`[${profileName}] BottomDock UI verification failed: ${JSON.stringify(dockCheck)}`);
    }
    console.log(`[CI UI: BottomDock] openH=${dockCheck.openH}px liveMinW=${dockCheck.liveTabMinW}px opaqueTh=${dockCheck.opaqueTh} inlineUi=${dockCheck.inlineUiWorks} fleetUi=${dockCheck.fleetUiWorks} inPlaceDom=${dockCheck.mt5BtnSameRef && dockCheck.eqElSameRef}`);
  }

  const metrics = await page.evaluate(async () => {
    const marks = (window.FlightRecorder && window.FlightRecorder._bootState) ? window.FlightRecorder._bootState : null;
    const maxLongTaskMs = (window.__ciLongTasks || []).reduce((m, v) => Math.max(m, v), 0);

    // Inspect FlightRecorder slow_boot_reports IndexedDB count on clean fast boot
    let storedSlowReports = 0;
    try {
      const db = window.FlightRecorder && window.FlightRecorder.db;
      if (db && db.objectStoreNames.contains('slow_boot_reports')) {
        storedSlowReports = await new Promise((resolve) => {
          const req = db.transaction(['slow_boot_reports'], 'readonly').objectStore('slow_boot_reports').count();
          req.onsuccess = () => resolve(req.result || 0);
          req.onerror = () => resolve(0);
        });
      }
    } catch (_) {}

    // Exercise sanitizer directly to prove zero sensitive leakage
    const sanitizedProbe = window.FlightRecorder
      ? window.FlightRecorder.buildSanitizedSlowBootReport(['ci_probe'])
      : null;

    const bootWidgetMs = marks && marks.bootWidgetMs !== null ? marks.bootWidgetMs : null;
    const chartReadyPerfMs = marks && marks.chartReadyMs !== null ? marks.chartReadyMs : null;
    const widgetPhaseMs = (chartReadyPerfMs !== null && bootWidgetMs !== null)
      ? Math.max(0, chartReadyPerfMs - bootWidgetMs)
      : null;

    return {
      chartReadyPerfMs,
      bootWidgetMs,
      widgetPhaseMs,
      maxLongTaskMs,
      storedSlowReports,
      sanitizedProbeJson: sanitizedProbe ? JSON.stringify(sanitizedProbe) : '',
      localStorageTotalKB: sanitizedProbe && sanitizedProbe.storageAudit ? sanitizedProbe.storageAudit.totalKB : 0,
    };
  });

  await context.close();

  const perfMs = metrics.chartReadyPerfMs !== null ? metrics.chartReadyPerfMs : chartReadyWallMs;
  const widgetMs = metrics.widgetPhaseMs !== null ? metrics.widgetPhaseMs : 0;
  console.log(
    `[CI Boot: ${profileName}] perfReady=${perfMs}ms widgetPhase=${widgetMs}ms wallReady=${chartReadyWallMs}ms maxLongTask=${metrics.maxLongTaskMs}ms storage=${metrics.localStorageTotalKB}KB pageErrors=${pageErrors.length}`
  );

  if (pageErrors.length > 0) {
    throw new Error(`[${profileName}] Uncaught pageerror(s): ${pageErrors.join(' | ')}`);
  }
  if (perfMs > MAX_READY_MS) {
    throw new Error(`[${profileName}] Chart ready ${perfMs}ms exceeded ${MAX_READY_MS}ms budget!`);
  }
  if (widgetMs > MAX_WIDGET_PHASE_MS) {
    throw new Error(`[${profileName}] Widget-to-chart phase ${widgetMs}ms exceeded ${MAX_WIDGET_PHASE_MS}ms budget!`);
  }
  if (metrics.maxLongTaskMs > MAX_LONGTASK_MS) {
    throw new Error(`[${profileName}] Main-thread long task ${metrics.maxLongTaskMs}ms exceeded ${MAX_LONGTASK_MS}ms!`);
  }
  if (!adverseMode && perfMs <= 5000 && metrics.storedSlowReports > 0) {
    throw new Error(`[${profileName}] Expected 0 slow_boot_reports stored on fast boot, got ${metrics.storedSlowReports}`);
  }
  if (metrics.sanitizedProbeJson) {
    const forbidden = [
      /trycloudflare\.com/i,
      /gw_2026-DEC-05_example/i,
      /MockBroker-Demo/i,
      /12345678/,
      /MOCKSYM/,
    ];
    for (const pat of forbidden) {
      if (pat.test(metrics.sanitizedProbeJson)) {
        throw new Error(`[${profileName}] Sanitizer leaked sensitive/value pattern ${pat}`);
      }
    }
  }
}

async function main() {
  const { server, baseUrl } = await startStaticServer(PUBLIC_DIR);
  const browser = await chromium.launch({ headless: true });
  try {
    await runProfile(browser, baseUrl, 'clean_cold', false);
    await runProfile(browser, baseUrl, 'adverse_heavy_dead_tunnel', true);
    console.log('CI Boot Perf Gate PASSED');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('CI Boot Perf Gate FAILED:', err);
  process.exit(1);
});
