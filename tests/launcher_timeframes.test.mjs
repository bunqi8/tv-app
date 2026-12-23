import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadModule(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = { window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, ...extra };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

const CACHES = [
    { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '1', barCount: 7141879, spanStartSec: 1009411200, spanEndSec: 1797811200 },
    { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: 'D', barCount: 5790, spanStartSec: 631411200, spanEndSec: 1797724800 },
    { broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '1', barCount: 5227010, spanStartSec: 1324771200, spanEndSec: 1797811200 },
    { broker: 'FYERS', symbol: 'NIFTY50-INDEX', res: '1', barCount: 872981, spanStartSec: 1387670400, spanEndSec: 1797638400 },
    { broker: 'FYERS', symbol: 'NIFTY50-INDEX', res: '5S', barCount: 86700, spanStartSec: 1795132800, spanEndSec: 1797638400 },
];

test('groupCachedSymbols separates servers and merges base caches per symbol', () => {
    const { TVStrategyLauncher: L } = loadModule('public/features/indicator_strategy/launcher.js');
    const groups = L.groupCachedSymbols(CACHES, { sym: 'THE 5%ERS:XAUUSD', res: '5' });
    assert.equal(groups.length, 3);
    assert.ok(groups[0].label.includes('FIVEPERCENTONLINE-REAL'));
    assert.ok(groups[0].bases['1'] && groups[0].bases.D);
    assert.ok(groups[1].label.includes('DERIV-DEMO'));
    assert.equal(groups[2].symbol, 'NSE:NIFTY50-INDEX');
    assert.ok(groups[2].bases['1'] && groups[2].bases['5S']);
});

test('buildTimeframeOptions derives 5m/15m/1H/4H from 1m, W/M from D, and 15S/30S from 5S', () => {
    const { TVStrategyLauncher: L } = loadModule('public/features/indicator_strategy/launcher.js');
    const groups = L.groupCachedSymbols(CACHES, { sym: 'THE 5%ERS:XAUUSD', res: '5' });
    const xauTfs = L.buildTimeframeOptions(groups[0], { sym: 'THE 5%ERS:XAUUSD', res: '5' }).flatMap((g) => g.options.map((o) => o.value));
    for (const tf of ['1', '5', '15', '30', '60', '240', 'D', 'W', 'M']) assert.ok(xauTfs.includes(tf), `missing ${tf}`);
    const niftyTfs = L.buildTimeframeOptions(groups[2], null).flatMap((g) => g.options.map((o) => o.value));
    for (const tf of ['5', '60', '5S', '15S', '30S']) assert.ok(niftyTfs.includes(tf), `missing ${tf}`);
});

test('runner aggregateBars handles 1m->5m, 5S->15S, and D->W/M; loadCachedBarsForBacktest honors broker', async () => {
    const readCalls = [];
    const slMod = loadModule('public/features/indicator_strategy/stream_loader.js');
    const sb = loadModule('public/features/indicator_strategy/runner.js', {
        TVStrategyStreamLoader: slMod.TVStrategyStreamLoader,
        TVBarCache: {
            listAllCaches: async () => CACHES,
            readBars: async (broker, symbol, res) => {
                readCalls.push({ broker, symbol, res });
                return {
                    bars: [
                        { time: Date.UTC(2026, 0, 5), open: 100, high: 110, low: 95, close: 105, volume: 10 }, // Mon
                        { time: Date.UTC(2026, 0, 6), open: 105, high: 115, low: 102, close: 112, volume: 20 }, // Tue
                        { time: Date.UTC(2026, 0, 12), open: 112, high: 120, low: 108, close: 118, volume: 30 }, // Next Mon
                    ]
                };
            }
        }
    });
    const R = sb.TVIndicatorStrategyRunner;
    const wk = R.aggregateBars([
        { time: Date.UTC(2026, 0, 5), open: 100, high: 110, low: 95, close: 105, volume: 10 },
        { time: Date.UTC(2026, 0, 6), open: 105, high: 115, low: 102, close: 112, volume: 20 },
        { time: Date.UTC(2026, 0, 12), open: 112, high: 120, low: 108, close: 118, volume: 30 },
    ], 'W');
    assert.equal(wk.length, 2);
    assert.equal(wk[0].high, 115);
    assert.equal(wk[0].volume, 30);

    const sec15 = R.aggregateBars([
        { time: 0, open: 1, high: 2, low: 1, close: 1.5, volume: 1 },
        { time: 5000, open: 1.5, high: 3, low: 1, close: 2, volume: 2 },
        { time: 15000, open: 2, high: 4, low: 2, close: 3, volume: 4 },
    ], 15 / 60);
    assert.equal(sec15.length, 2);
    assert.equal(sec15[0].high, 3);
    assert.equal(sec15[0].volume, 3);

    const rd = await R.loadCachedBarsForBacktest('XAUUSD', 'W', { broker: 'MT5@FIVEPERCENTONLINE-REAL' });
    assert.equal(rd.broker, 'MT5@FIVEPERCENTONLINE-REAL');
    assert.equal(rd.sourceRes, 'D');
    assert.equal(rd.aggTo, 'W');
    assert.equal(rd.bars.length, 2);

    await R.loadCachedBarsForBacktest('XAUUSD', '5', { broker: 'MT5@DERIV-DEMO' });
    assert.equal(readCalls[readCalls.length - 1].broker, 'MT5@DERIV-DEMO');
});
