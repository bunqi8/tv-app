import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BA = require('../public/features/bid_ask_quotes.js');

test('TVBidAskQuotes serves official TradingView quote payloads, notifies subscribers, and bounds cache at 150 symbols', async () => {
    const received = [];
    BA.subscribeQuotes(['DERIV:BTCUSD'], [], (data) => received.push(...data), 'guid_1');
    BA.emit({ name: 'DERIV:BTCUSD' }, 'BTCUSD', 47200, 47192.5, 47210.5);
    assert.ok(received.length >= 1);
    const q = received[received.length - 1];
    assert.equal(q.s, 'ok');
    assert.equal(q.n, 'DERIV:BTCUSD');
    assert.equal(q.v.bid, 47192.5);
    assert.equal(q.v.ask, 47210.5);
    assert.equal(q.v.lp, 47200);

    const got = await new Promise((res) => BA.getQuotes(['DERIV:BTCUSD'], res));
    assert.equal(got[0].v.bid, 47192.5);
    assert.equal(got[0].v.ask, 47210.5);

    BA.unsubscribeQuotes('guid_1');
    const beforeLen = received.length;
    BA.emit({ name: 'DERIV:BTCUSD' }, 'BTCUSD', 47205, 47200, 47215);
    assert.equal(received.length, beforeLen, 'unsubscribed listener must not receive updates');

    for (let i = 0; i < 180; i++) BA.emit(null, `SYM${i}`, 100 + i, 99 + i, 101 + i);
    assert.ok(BA._cacheSize() <= 150, 'quote cache must stay O(1) bounded <= 150');
});

test('datafeed.js wires official getQuotes/subscribeQuotes/unsubscribeQuotes and bid_ask_quotes enables native TV overrides', () => {
    const dfSrc = fs.readFileSync(path.resolve('public/datafeed.js'), 'utf8');
    const baSrc = fs.readFileSync(path.resolve('public/features/bid_ask_quotes.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.resolve('public/main.js'), 'utf8');
    assert.ok(dfSrc.includes('getQuotes:') && dfSrc.includes('subscribeQuotes:') && dfSrc.includes('unsubscribeQuotes:'), 'datafeed must expose official quotes API');
    assert.ok(dfSrc.includes('tick.bid, tick.ask'), 'datafeed must forward bid & ask on live ticks');
    assert.ok(baSrc.includes("'mainSeriesProperties.bidAsk.visible': true") && baSrc.includes("'scalesProperties.showBidAskLabels': true"), 'must align native TV bid/ask properties');
    assert.ok(baSrc.includes("shape: 'horizontal_line'") && baSrc.includes('disableSave: true') && baSrc.includes('disableUndo: true') && baSrc.includes('disableSelection: true'), 'must render 2 locked non-saved official horizontal_line shapes with zero clutter');
    assert.ok(mainSrc.includes('features/bid_ask_quotes.js'), 'main.js must load bid_ask_quotes post-chart');
});

test('MT5 hides native Last Price line/pill when Bid+Ask spread is active; Fyers keeps all three', async () => {
    const overridesLog = [];
    const shapes = [];
    let currentSym = 'DERIV:BTCUSD';
    let nextId = 1;
    let inReplay = false;
    const mockWindow = {
        localStorage: { getItem: () => null, setItem: () => {} },
        TVBarReplay: { isActive: () => inReplay },
        tvWidget: {
            applyOverrides: (o) => overridesLog.push(o),
            activeChart: () => ({
                symbol: () => currentSym,
                createShape: async (pt, opts) => {
                    const id = `shape_${nextId++}`;
                    shapes.push({ id, pt, opts });
                    return id;
                },
                getShapeById: () => ({ setPoints: () => {} }),
                removeEntity: () => {},
                onSymbolChanged: () => ({ subscribe: () => {} }),
            }),
        },
        requestAnimationFrame: (fn) => { fn(); return 1; },
        addEventListener: () => {},
    };
    const origWindow = globalThis.window;
    globalThis.window = mockWindow;
    const modPath = require.resolve('../public/features/bid_ask_quotes.js');
    delete require.cache[modPath];
    try {
        const mod = require(modPath);
        assert.equal(mod.isFyersSymbol('DERIV:BTCUSD'), false);
        assert.equal(mod.isFyersSymbol('NSE:NIFTY50-INDEX'), true);
        assert.equal(mod.isFyersSymbol('MCX:CRUDEOIL'), true);
        assert.equal(mod.isFyersSymbol('BSE:SENSEX'), true);
        assert.equal(mod.isFyersSymbol('RELIANCE', { exchange: 'NSE' }), true);
        assert.equal(mod.isFyersSymbol('BTCUSD', { exchange: 'DERIV' }), false);

        // MT5 with active spread -> hide Last line & pill
        mod.emit({ name: 'DERIV:BTCUSD', exchange: 'DERIV' }, 'BTCUSD', 47039.45, 47031.45, 47050.21);
        await mod.syncLinesNow();
        assert.equal(mod._lastPriceVisible(), false);
        const lastOvMt5 = overridesLog[overridesLog.length - 1];
        assert.equal(lastOvMt5['mainSeriesProperties.showPriceLine'], false);
        assert.equal(lastOvMt5['scalesProperties.showSeriesLastValue'], false);

        // Fyers with active spread -> keep all 3 lines (Last + Bid + Ask)
        currentSym = 'NSE:RELIANCE-EQ';
        mod.emit({ name: 'NSE:RELIANCE-EQ', exchange: 'NSE' }, 'RELIANCE-EQ', 2500.1, 2500.0, 2500.5);
        await mod.syncLinesNow();
        assert.equal(mod._lastPriceVisible(), true);
        const lastOvFy = overridesLog[overridesLog.length - 1];
        assert.equal(lastOvFy['mainSeriesProperties.showPriceLine'], true);
        assert.equal(lastOvFy['scalesProperties.showSeriesLastValue'], true);

        // MT5 during Bar Replay -> restore Last line & pill
        currentSym = 'DERIV:BTCUSD';
        inReplay = true;
        await mod.syncLinesNow();
        assert.equal(mod._lastPriceVisible(), true);

        // MT5 with zero spread -> keep Last line & pill so chart is never bare
        inReplay = false;
        mod.emit({ name: 'DERIV:BTCUSD', exchange: 'DERIV' }, 'BTCUSD', 47000, 47000, 47000);
        await mod.syncLinesNow();
        assert.equal(mod._lastPriceVisible(), true);
    } finally {
        delete require.cache[modPath];
        if (origWindow === undefined) delete globalThis.window;
        else globalThis.window = origWindow;
    }
});
