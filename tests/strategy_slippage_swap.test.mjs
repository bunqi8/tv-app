import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const testerMath = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));
const brokerDefaults = require(path.join(ROOT, 'public/features/indicator_strategy/broker_defaults.js'));

test('XAUUSD slippagePips (70p = 0.70/side) and swapPerLotPerDay ($100/lot/d = $1/0.01 lot/d) match exact broker math', () => {
    const t0 = Date.UTC(2026, 0, 10, 12, 0, 0);
    const t3 = Date.UTC(2026, 0, 13, 12, 0, 0); // 3 UTC nights held
    const sigs = [
        { time: t0, action: 'BUY', chainId: 'S1', price: 100, symbol: 'DERIV:XAUUSD' },
        { time: t3, action: 'CLOSE', chainId: 'S1', price: 110, symbol: 'DERIV:XAUUSD', tag: 'TP' },
    ];
    const res = testerMath.simulateSignals('TestSlipSwap', sigs, {
        symbol: 'DERIV:XAUUSD',
        contractSize: 100,
        pipUnit: 0.01,
        fixedLots: 0.01,
        commissionPerLot: 0,
        spreadPips: 0,
        slippagePips: 70,
        swapPerLotPerDay: 100, // $1 per 0.01 lot per day
    });
    assert.equal(res.closedChains.length, 1);
    const ch = res.closedChains[0];
    assert.equal(ch.entries[0].price, 100.7, 'BUY @ 100 with 70p XAUUSD slippage must execute @ 100.70');
    assert.equal(ch.exits[0].price, 109.3, 'SELL exit @ 110 with 70p XAUUSD slippage must execute @ 109.30');
    assert.equal(ch.exits[0].swap, -3);
    assert.equal(ch.swapTotal, 3);
    assert.equal(ch.netPnL, 5.6, 'gross (109.30-100.70)*100*0.01=$8.60 minus $3.00 swap = $5.60');
    assert.equal(res.config.slippagePips, 70);
    assert.equal(res.config.swapPerLotPerDay, 100);

    // SHORT mirror: SELL @ 100 -> executes @ 99.30; exit BUY @ 90 -> executes @ 90.70; same-day = $0 swap
    const sSame0 = Date.UTC(2026, 0, 14, 10, 0, 0);
    const sSame1 = Date.UTC(2026, 0, 14, 16, 0, 0);
    const resShort = testerMath.simulateSignals('TestShort', [
        { time: sSame0, action: 'SELL', chainId: 'S2', price: 100, symbol: 'DERIV:XAUUSD' },
        { time: sSame1, action: 'CLOSE', chainId: 'S2', price: 90, symbol: 'DERIV:XAUUSD', tag: 'TP' },
    ], {
        symbol: 'DERIV:XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, slippagePips: 70, swapPerLotPerDay: 100,
    });
    assert.equal(resShort.closedChains[0].entries[0].price, 99.3);
    assert.equal(resShort.closedChains[0].exits[0].price, 90.7);
    assert.equal(resShort.closedChains[0].swapTotal, 0, 'same-day intraday trade pays $0 overnight swap');
    assert.equal(resShort.closedChains[0].netPnL, 8.6);

    // Open position held 2 nights deducts accrued swap from unrealizedPnL; negative swap adds credit
    const resOpen = testerMath.simulateSignals('TestOpenSwap', [
        { time: t0, action: 'BUY', chainId: 'O1', price: 100, symbol: 'DERIV:XAUUSD' },
    ], {
        symbol: 'DERIV:XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, slippagePips: 70, swapPerLotPerDay: 100,
        markPrice: 105.7, markTimeMs: Date.UTC(2026, 0, 12, 12, 0, 0),
    });
    assert.equal(resOpen.openChains[0].swap, -2);
    assert.equal(resOpen.openChains[0].unrealizedPnL, 3, '(105.70-100.70)*100*0.01=$5 minus $2 swap = $3');

    const resCredit = testerMath.simulateSignals('TestSwapCredit', sigs, {
        symbol: 'DERIV:XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, slippagePips: 0, swapPerLotPerDay: -50,
    });
    assert.equal(resCredit.closedChains[0].swapTotal, -1.5);
    assert.equal(resCredit.closedChains[0].netPnL, 11.5);

    // Broker server midnight rollover (e.g. The5ers GMT+2 = 22:00 UTC reset): 21:30Z -> 22:30Z crosses 1 reset on GMT+2, 0 on UTC
    const r0 = Date.UTC(2026, 0, 14, 21, 30, 0);
    const r1 = Date.UTC(2026, 0, 14, 22, 30, 0);
    const rSigs = [
        { time: r0, action: 'BUY', chainId: 'R1', price: 100, symbol: 'XAUUSD' },
        { time: r1, action: 'CLOSE', chainId: 'R1', price: 100, symbol: 'XAUUSD', tag: 'TP' },
    ];
    const rUtc = testerMath.simulateSignals('ResetUtc', rSigs, { symbol: 'XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, swapPerLotPerDay: 100, swapTzOffsetSec: 0 });
    const rGmt2 = testerMath.simulateSignals('ResetGmt2', rSigs, { symbol: 'XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, swapPerLotPerDay: 100, swapTzOffsetSec: 7200 });
    assert.equal(rUtc.closedChains[0].swapTotal, 0, '21:30Z->22:30Z does not cross UTC midnight');
    assert.equal(rGmt2.closedChains[0].swapTotal, 1, '21:30Z->22:30Z crosses GMT+2 broker midnight once');
});

test('broker_defaults, temp_paper, strategy_panel_ui & strategy_settings wire slippagePips & swapPerLotPerDay cleanly', () => {
    const bd = brokerDefaults.resolveBrokerDefaults('DERIV:XAUUSD', {
        account: { commissionPerLot: 7, spreadPips: 25, slippagePips: 70, swapPerLotPerDay: 100 },
    });
    assert.equal(bd.pipUnit, 0.01);
    assert.equal(bd.slippagePips, 70);
    assert.equal(bd.swapPerLotPerDay, 100);

    const uiSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    const ssSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    const tpSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/temp_paper.js'), 'utf8');
    const tbSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(uiSrc.includes('id="tvss-slip"') && uiSrc.includes('id="tvss-swap"'));
    assert.ok(ssSrc.includes("querySelector('#tvss-slip')") && ssSrc.includes("querySelector('#tvss-swap')"));
    assert.ok(tpSrc.includes('acc.slippagePips = slippagePips') && tpSrc.includes('swap: swapFee !== 0 ? Number((-swapFee).toFixed(2)) : 0'));
    assert.ok(tbSrc.includes('slippagePips: effSlip, swapPerLotPerDay: effSwap'));
});
