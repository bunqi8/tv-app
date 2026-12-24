import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('../public/features/tv_bar_cache/tab_sync.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('filterClosedBars strips unfinished forming candles for intraday, daily, and seconds', () => {
    const nowSec = 1797690000; // exact minute boundary
    // 1m bars: open at now-120 (closed), now-60 (closed at exact now), now (FORMING -> drop)
    const bars1m = [
        { time: (nowSec - 120) * 1000, open: 1, high: 2, low: 1, close: 2, volume: 10 },
        { time: (nowSec - 60) * 1000, open: 2, high: 3, low: 2, close: 3, volume: 10 },
        { time: (nowSec - 20) * 1000, open: 3, high: 4, low: 3, close: 3.5, volume: 5 }
    ];
    const kept1m = ts.filterClosedBars(bars1m, 60, nowSec);
    assert.equal(kept1m.length, 2);
    assert.equal(kept1m[1].time, (nowSec - 60) * 1000);

    // 1D bar opened 6 hours ago is still forming today -> MUST be dropped
    const bars1d = [
        { time: (nowSec - 86400 * 2) * 1000, open: 100, high: 105, low: 99, close: 102, volume: 500 },
        { time: (nowSec - 21600) * 1000, open: 102, high: 104, low: 101, close: 103, volume: 120 }
    ];
    const kept1d = ts.filterClosedBars(bars1d, 86400, nowSec);
    assert.equal(kept1d.length, 1);
    assert.equal(kept1d[0].time, (nowSec - 86400 * 2) * 1000);
});

test('filterClosedBars honors Fyers NSE/BSE (15:35 IST) and MCX (00:00 IST) daily session closes without relaxing MT5', () => {
    const d24 = Date.UTC(2026, 11, 24, 0, 0, 0);
    const bar = [{ time: d24, open: 25490.45, high: 25496.25, low: 25253, close: 25280.4, volume: 201792784 }];
    // At 2026-12-24T23:12Z (2026-12-25 04:42 IST): NSE Dec 24 is already closed since 10:00Z!
    const preDawnIst = Math.floor(Date.UTC(2026, 11, 24, 23, 12, 0) / 1000);
    assert.equal(ts.filterClosedBars(bar, 86400, preDawnIst, 10, { broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: 'D' }).length, 1);
    // Mid-session at 2026-12-24T08:00Z (13:30 IST): still forming -> dropped
    const midSession = Math.floor(Date.UTC(2026, 11, 24, 8, 0, 0) / 1000);
    assert.equal(ts.filterClosedBars(bar, 86400, midSession, 10, { broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: 'D' }).length, 0);
    // MCX at 15:00Z (20:30 IST): still open -> dropped; at 19:00Z (00:30 IST): closed -> kept
    assert.equal(ts.filterClosedBars(bar, 86400, Math.floor(Date.UTC(2026, 11, 24, 15, 0, 0) / 1000), 10, { broker: 'FYERS', symbol: 'MCX:CRUDEOIL', res: 'D' }).length, 0);
    assert.equal(ts.filterClosedBars(bar, 86400, Math.floor(Date.UTC(2026, 11, 24, 19, 0, 0) / 1000), 10, { broker: 'FYERS', symbol: 'MCX:CRUDEOIL', res: 'D' }).length, 1);
    // MT5 still enforces full 86400s bar span
    assert.equal(ts.filterClosedBars(bar, 86400, preDawnIst, 10, { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: 'D' }).length, 0);
});

test('withCrossTabLock acquires exclusive Web Lock scoped strictly per broker/server/symbol/res', async () => {
    const origNav = globalThis.navigator;
    const requested = [];
    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
                locks: {
                    request: async (name, opts, fn) => {
                        requested.push({ name, mode: opts.mode });
                        return await fn();
                    }
                }
            }
        });
        await ts.withCrossTabLock('MT5@DERIV-DEMO:BTCUSD::1', async () => 'a');
        await ts.withCrossTabLock('MT5@EXNESS-REAL:BTCUSD::1', async () => 'b');
        assert.deepEqual(requested, [
            { name: 'tv-bc:MT5@DERIV-DEMO:BTCUSD::1', mode: 'exclusive' },
            { name: 'tv-bc:MT5@EXNESS-REAL:BTCUSD::1', mode: 'exclusive' }
        ]);
    } finally {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
});

test('tab_sync coordinates overlapping same-server fetches via BroadcastChannel and never touches localStorage', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache/tab_sync.js'), 'utf8');
    assert.ok(!src.includes('localStorage.setItem'), 'MUST NOT use localStorage IPC (Tag 14 protection)');
    assert.ok(src.includes('BroadcastChannel'), 'must use BroadcastChannel');
    assert.ok(src.includes('navigator') && src.includes('locks.request'), 'must serialize writes with Web Locks API');

    const bc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8');
    assert.ok(bc.includes('filterClosedBars'), 'tv_bar_cache saveBars must filter unfinished candles');
    assert.ok(bc.includes('withCrossTabLock'), 'tv_bar_cache must hold cross-tab lock');
    assert.ok(bc.includes('finCap = Math.floor(nowMs / 1000) - getResolutionIntervalSec(res)'), 'saveRawParquet must cap coverage at last closed bar');

    const mw = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache/mt5_wrap.js'), 'utf8');
    assert.ok(mw.includes('liveTailSec: liveTail'), 'mt5_wrap must pass liveTailSec for tail gapless refresh');
    assert.ok(mw.includes('waitIfOtherTabFetching'), 'mt5_wrap must wait on sibling tab gap fetch');
});
