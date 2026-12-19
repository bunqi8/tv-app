import assert from 'node:assert/strict';

export const suite = 'exit_notify';

export const cases = [
  {
    name: 'desktop_and_mobile_notifications_and_receipt_geometry',
    async run({ page, origin }) {
      for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(vp);
        await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
        await page.addScriptTag({ url: `${origin}/flight_recorder.js` });
        await page.addScriptTag({ url: `${origin}/features/exit_all_slippage.js` });

        const metrics = await page.evaluate(() => {
          for (let i = 1; i <= 183; i++) {
            window.TVNotify.show({
              type: 'success',
              batchTitle: 'Positions Closed',
              groupKey: 'mt5_batch:closed',
              mergeItem: `SELL XAUUSD +$1.00 (#99${i})`,
              message: `Closed #99${i}`
            });
          }
          const bar = document.querySelector('.tv-nb-bar[data-group-key="mt5_batch:closed"]');
          const hub = document.getElementById('tv-top-notice-hub');
          const barRect = bar.getBoundingClientRect();

          const ui = {
            currentSymbol: 'XAUUSD',
            currentBid: 3650.61,
            currentAsk: 3650.9,
            _normalizeCleanSymbol: s => String(s || '').toUpperCase(),
            _getSymbolDecimals: () => 2,
            _escHtml: v => String(v ?? ''),
            _estimatePositionPnlAtPrice: (p, px) => Number(((px - p.open_price) * (p.lots || 0.01) * 100).toFixed(4)),
            closeExitAllConfirmModal: () => {
              document.getElementById('tv-exit-all-confirm-modal').style.display = 'none';
              ui._exitAllReceipt = null;
              window.TVExitAllSlippage.flushDeferredNotice(ui);
            }
          };
          const pos = Array.from({ length: 12 }, (_, i) => ({
            ticket: 993400 + i, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3651, current_price: 3650.61, swap: 0, profit: -0.39
          }));
          const pre = window.TVExitAllSlippage.snapshotPositions(ui, pos);
          const resps = pos.map((p, i) => ({ success: true, ticket: p.ticket, fill_price: i >= 6 ? 3650.31 : 3650.61, point: 0.01, realized_profit: i >= 6 ? -0.69 : -0.39 }));
          const slip = window.TVExitAllSlippage.summarizeSlippage(ui, { preSnapshots: pre, closeResponses: resps, currencySym: '$' });
          const receipt = { closed: 12, failed: 0, cancelled: 0, accBadgeLabel: 'Deriv-Demo', currencySym: '$', slippage: slip, timing: { calledAtMs: 1700000000100, executedAtMs: 1700000004350, diffMs: 4250, serverExecMs: 3900, execTransport: 'mql5_async', ratePerSec: 38.4 } };
          window.TVExitAllSlippage.renderReceiptModal(ui, receipt);
          window.TVExitAllSlippage.showPersistentNotice(ui, 'Exited 12 trades · Slippage Cost', slip, receipt);

          const modal = document.getElementById('tv-exit-all-confirm-modal');
          const card = document.getElementById('tv-exit-all-card');
          const cardRect = card.getBoundingClientRect();
          const barDuringModal = document.querySelector('.tv-nb-bar[data-notice-id="tv-exit-all-slippage-bar"]');

          return {
            hubZ: Number(getComputedStyle(hub).zIndex),
            modalZ: Number(getComputedStyle(modal).zIndex),
            barRect: { left: barRect.left, right: barRect.right, width: barRect.width, height: barRect.height },
            barText: bar._rawMsg,
            cardRect: { left: cardRect.left, right: cardRect.right, width: cardRect.width },
            hasOverlapExitBar: Boolean(barDuringModal),
            hasTimingText: /Diff 4\.25s/.test(modal.innerHTML),
            hasAsyncPill: /⚡ MQL5 Async · 38\/s/.test(modal.innerHTML)
          };
        });

        assert.equal(metrics.hubZ < metrics.modalZ, true, `Expected notice hub z-index (${metrics.hubZ}) < modal z-index (${metrics.modalZ})`);
        assert.equal(metrics.hasOverlapExitBar, false, 'Exit summary bar must not overlap open Receipt modal');
        assert.equal(metrics.hasTimingText, true, 'Timing Diff 4.25s missing from modal');
        assert.equal(metrics.hasAsyncPill, true, 'MQL5 Async rate pill missing from receipt modal');
        assert.equal(metrics.barRect.right <= vp.width + 1, true, `Toast right ${metrics.barRect.right} exceeded viewport ${vp.width}`);
        assert.equal(metrics.barRect.height <= 90, true, `Merged 183-close toast too tall (${metrics.barRect.height}px)`);
        const rightGap = vp.width - metrics.cardRect.right;
        assert.equal(Math.abs(metrics.cardRect.left - rightGap) <= 4, true, `Expected centered receipt card on ${vp.width}px (left=${metrics.cardRect.left}, rightGap=${rightGap})`);
      }
    },
  },
];
