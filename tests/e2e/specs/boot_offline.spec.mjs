import assert from 'node:assert/strict';

export const suite = 'boot';

export const cases = [
  {
    name: 'harness_and_core_assets_reachable',
    async run({ page, origin }) {
      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      const res = await page.evaluate(async () => {
        const urls = ['/app_loader.js', '/features/bar_replay.js', '/features/replay/math.js', '/__mock/health'];
        const statuses = [];
        for (const u of urls) {
          const r = await fetch(u);
          statuses.push({ url: u, ok: r.ok, status: r.status });
        }
        return statuses;
      });
      for (const s of res) {
        assert.equal(s.ok, true, `Expected 200 for ${s.url}, got ${s.status}`);
      }
    },
  },
  {
    name: 'synthetic_bars_mock_endpoint',
    async run({ page, origin }) {
      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      const data = await page.evaluate(async () => {
        const r = await fetch('/__mock/bars?count=50');
        return r.json();
      });
      assert.equal(data.s, 'ok');
      assert.equal(data.bars.length, 50);
    },
  },
];
