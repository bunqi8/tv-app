import assert from 'node:assert/strict';

export const suite = 'fyers_indus_history';

function makeJwt(payload) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b(payload)}.sig`;
}

export const cases = [
  {
    name: 'heals_stale_idb_completes_full_year_in_bg_and_encrypts_bridge_e2e',
    async run({ page, origin }) {
      const nowSec = Math.floor(Date.now() / 1000);
      const jwt = makeJwt({ account_status: 'ACTIVE', at_hash: 'gAAA_BROWSER_E2E_TID', exp: nowSec + 10800 });

      await page.route('https://br.example.com/**', async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const hdrs = req.headers();
        if (u.pathname.endsWith('/api/fyers-relay/history')) {
          const f = Number(u.searchParams.get('from'));
          const t = Number(u.searchParams.get('to'));
          // Simulate FYERS capping a single 1y response at 100 days (up to 450 bars)
          const chunkStart = Math.max(f, t - 100 * 86400);
          const count = 420;
          const step = Math.max(300, Math.floor((t - chunkStart) / count));
          const candles = Array.from({ length: count }, (_, i) => [chunkStart + i * step, 25000, 25050, 24980, 25020, 100]);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({ s: 'ok', candles, _sawE2e: Boolean(hdrs['x-fyers-auth-e2e']), _sawTidInQs: u.searchParams.has('token_id') }),
          });
          return;
        }
        await route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
      });

      await page.route('https://api-t1.fyers.in/data/history/fno/expired/historical-data*', async (route) => {
        const dec09 = Math.floor(Date.UTC(2025, 11, 9, 9, 15, 0) / 1000);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ s: 'ok', code: 200, candles: [[dec09 - 1800, 115, 125, 110, 122, 500]] }),
        });
      });

      await page.goto(`${origin}/harness.html`, { waitUntil: 'domcontentloaded' });
      const res = await page.evaluate(async ({ jwtTok, now }) => {
        const log = [];
        const origFetch = window.fetch.bind(window);
        window.fetch = async (url, init = {}) => {
          const h = init.headers || {};
          log.push({ url: String(url), hasE2E: Boolean(h['X-Fyers-Auth-E2E']), hasRaw: Boolean(h['X-Fyers-Auth']), hasTidQs: String(url).includes('token_id=') });
          return origFetch(url, init);
        };
        window.MT5API = {
          getActiveEndpoint: () => ({ url: 'https://br.example.com/gw_1', status: 'online', enabled: true, apiKey: 'br_secret_e2e_browser' }),
          getReqHeaders: (ep) => ({ 'X-Bridge-Key': ep.apiKey }),
          _getCleanSecret: (v) => String(v || '').trim(),
          async encryptE2EPayload(plaintext, apiKey) {
            const rawKey = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(apiKey).trim()));
            const key = await window.crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt']);
            const iv = window.crypto.getRandomValues(new Uint8Array(12));
            const ct = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
            return `e2e:v1:${btoa(String.fromCharCode(...iv))}:${btoa(String.fromCharCode(...new Uint8Array(ct)))}`;
          },
        };
        window.FyersAPI = {
          token: 'APP:TOK',
          normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
          getAccounts: () => [{ id: 'FY1', webuiAccessToken: jwtTok, webuiExpiresAt: now + 10800 }],
          getActiveAccount: () => ({ id: 'FY1', webuiAccessToken: jwtTok, webuiExpiresAt: now + 10800 }),
          isWebuiExpired: () => false,
          isRefreshExpired: () => false,
          getHistory: async () => [],
          getDeepHistory: async () => ({ data: [], hadError: true }),
        };
        for (const src of ['/features/tv_bar_cache.js', '/features/fyers_expired_fno.js', '/features/fyers_indus_history.js']) {
          await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = reject;
            document.head.appendChild(s);
          });
        }

        // 1. Seed stale pre-v2 GOLDM cache stuck at -5d with bogus isEnd:true and confirm schema v2 auto-heals
        const idb = await new Promise((resolve) => { const r = indexedDB.open('tv_compressed_bar_cache_v1', 1); r.onsuccess = () => resolve(r.result); });
        const staleKey = 'FYERS|MCX:GOLDM26DEC121000PE|5';
        const recentTs = (now - 3 * 86400) * 1000;
        const staleEncoded = await window.TVBarCache.encodeBars([{ time: recentTs, open: 650, high: 660, low: 640, close: 655, volume: 10 }], staleKey);
        await new Promise((resolve) => {
          const tx = idb.transaction(['meta', 'blobs'], 'readwrite');
          tx.objectStore('meta').put({ key: staleKey, broker: 'FYERS', symbol: 'MCX:GOLDM26DEC121000PE', res: '5', tier: 'intraday', ranges: [{ start: now - 365 * 86400, end: now - 60, isEnd: true }], barCount: 1, codec: staleEncoded.codec, compressedBytes: staleEncoded.payload.byteLength, earliestMs: recentTs, latestMs: recentTs, updatedAt: Date.now() });
          tx.objectStore('blobs').put({ key: staleKey, codec: staleEncoded.codec, payload: staleEncoded.payload, updatedAt: Date.now() });
          tx.oncomplete = resolve;
        });
        const goldRes = await window.FyersAPI.getDeepHistory('MCX:GOLDM26DEC121000PE', '5', now - 90 * 86400, now - 5 * 86400);

        // 2. Open fresh NIFTY50-INDEX (server caps chunk1 at 100d -> bg fill loads rest of 1y -> scrollbacks make 0 API calls)
        const nifty1 = await window.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', now - 5 * 86400, now - 60);
        await window.FyersIndusHistory.waitForBackgroundFill();
        const callsAfterBg = log.filter((x) => x.url.includes('NSE%3ANIFTY50-INDEX')).length;
        const niftyScroll150 = await window.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', now - 160 * 86400, now - 140 * 86400);
        const niftyScroll280 = await window.FyersAPI.getDeepHistory('NSE:NIFTY50-INDEX', '5', now - 290 * 86400, now - 270 * 86400);
        const callsAfterScroll = log.filter((x) => x.url.includes('NSE%3ANIFTY50-INDEX')).length;

        // 3. Expired F&O goes strictly to Expired endpoint
        const expOut = await window.FyersAPI.getDeepHistory('NSE:NIFTY25D0925900CE', '5', now - 5 * 86400, now - 60);
        const expToIndus = log.some((x) => x.url.includes('NIFTY25D0925900CE') && x.url.includes('/api/fyers-relay/'));
        const expToExpired = log.some((x) => x.url.includes('NIFTY25D0925900CE') && x.url.includes('/expired/historical-data'));

        return {
          goldBars: goldRes.data.length,
          nifty1Bars: nifty1.data.length,
          callsAfterBg,
          callsAfterScroll,
          scroll150Bars: niftyScroll150.data.length,
          scroll280Bars: niftyScroll280.data.length,
          expBars: expOut.data.length,
          expToIndus,
          expToExpired,
          allBridgeE2E: log.filter((x) => x.url.includes('/api/fyers-relay/')).every((x) => x.hasE2E && !x.hasRaw && !x.hasTidQs),
        };
      }, { jwtTok: jwt, now: nowSec });

      assert.equal(res.goldBars > 100, true, 'Stale GOLDM cache must self-heal and load historical bars');
      assert.equal(res.nifty1Bars > 0, true);
      assert.equal(res.callsAfterBg > 1, true, 'Background fill must fetch remaining 1y slices when server caps at 100d');
      assert.equal(res.callsAfterScroll, res.callsAfterBg, 'Scrolling -150d and -280d must use 0 extra API calls from IDB');
      assert.equal(res.scroll150Bars > 0 && res.scroll280Bars > 0, true);
      assert.equal(res.expBars, 1);
      assert.equal(res.expToIndus, false);
      assert.equal(res.expToExpired, true);
      assert.equal(res.allBridgeE2E, true);
    },
  },
];
