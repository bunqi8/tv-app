import assert from 'node:assert/strict';

export const suite = 'replay';

export const cases = [
  {
    name: 'modular_replay_math_and_ui_load',
    async run({ page, origin }) {
      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      await page.addScriptTag({ url: `${origin}/features/replay/math.js` });
      await page.addScriptTag({ url: `${origin}/features/replay/speed_menu_ui.js` });

      const out = await page.evaluate(() => {
        const M = window.__TVReplayMath;
        const U = window.__TVReplaySpeedUI;
        return {
          hasMath: Boolean(M && typeof M.clampHoldSpeed === 'function'),
          backDef: M.HOLD_DEFAULT_BACK_BPS,
          fwdDef: M.HOLD_DEFAULT_FWD_BPS,
          hasSpeedUi: Boolean(U && typeof U.buildSpeedPopoverHTML === 'function'),
        };
      });

      assert.equal(out.hasMath, true);
      assert.equal(out.backDef, 10);
      assert.equal(out.fwdDef, 25);
      assert.equal(out.hasSpeedUi, true);
    },
  },
  {
    name: 'offline_route_blocks_external_hosts',
    async run({ page, origin, offline }) {
      if (!offline) return;
      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      const result = await page.evaluate(async () => {
        try {
          const r = await fetch('https://api.github.com/rate_limit');
          return await r.json();
        } catch (err) {
          return { aborted: true, message: String(err) };
        }
      });
      assert.equal(Boolean(result.offlineMock || result.aborted), true);
    },
  },
];
