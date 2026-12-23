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

test('TVChainTpOverride covers Spread, Slippage (Gap), Comm, Swap, and BE TP independently on real OHLC bars', () => {
    const tpOv = require(path.join(ROOT, 'public/features/indicator_strategy/chain_tp_override.js'));
    const runCache = require(path.join(ROOT, 'public/features/indicator_strategy/run_cache.js'));
    const feeCtx = { contractSize: 100, pipUnit: 0.01, spreadPips: 59, slippagePips: 70, commissionPerLot: 5, swapPerLotPerDay: 100, swapTzOffsetSec: 0 };
    const t0 = Date.UTC(2026, 0, 10, 22, 0, 0);
    const tNext = Date.UTC(2026, 0, 11, 2, 0, 0); // 1 UTC night rollover

    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: false }, feeCtx, t0, tNext).toFixed(4)), 0);
    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: true, coverSpread: true, coverSlippage: false, coverCommission: false, coverSwap: false }, feeCtx, t0, tNext).toFixed(4)), 0.59);
    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: true, coverSpread: false, coverSlippage: true, coverCommission: false, coverSwap: false }, feeCtx, t0, tNext).toFixed(4)), 1.4);
    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: true, coverSpread: false, coverSlippage: false, coverCommission: true, coverSwap: false }, feeCtx, t0, tNext).toFixed(4)), 0.1);
    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: true, coverSpread: false, coverSlippage: false, coverCommission: false, coverSwap: true }, feeCtx, t0, tNext).toFixed(4)), 1);
    assert.equal(Number(tpOv.calcFeeOffsetPts({ coverFeesInTp: true, coverSpread: true, coverSlippage: true, coverCommission: true, coverSwap: true }, feeCtx, t0, tNext).toFixed(4)), 3.09);

    // Real OHLC LONG test: raw TP = 110, fees = 2.09 intraday + 1.00 after midnight = 3.09 -> adjTp = 113.09
    // Bar 1 reaches only 112.00 (strategy CLOSE @ 110 must be suppressed); Bar 2 crosses midnight & hits 113.10 -> fills @ 113.09 -> net = +$10.00!
    const ov = tpOv.createBarTpOverride({ tpMode: 'auto', slMode: 'auto', coverFeesInTp: true, coverSpread: true, coverSlippage: true, coverCommission: true, coverSwap: true, coverBeTp: true }, feeCtx);
    const s0 = ov.onBar({ time: t0, open: 100, high: 101, low: 99, close: 100 }, [{ time: t0, action: 'BUY', chainId: 'F1', price: 100, sl: 90, tp: 110, tag: 'TL_TOUCH_BUY', symbol: 'XAUUSD' }], 0);
    assert.equal(Number(s0[0].tp.toFixed(2)), 102.09 + 10); // wait: 110 + 2.09 = 112.09
    const s1 = ov.onBar({ time: t0 + 300_000, open: 109, high: 112.0, low: 108, close: 111.5 }, [{ time: t0 + 300_000, action: 'CLOSE', chainId: 'F1', price: 110, tag: 'TL_TP' }], 1);
    assert.equal(s1.length, 0, 'premature TP @ 110 before reaching fee-covered 112.09 must be suppressed');
    const s2 = ov.onBar({ time: tNext, open: 111.5, high: 113.10, low: 111, close: 113.0 }, [], 2);
    assert.equal(s2[0].action, 'UPDATE_TP');
    assert.equal(Number(s2[0].tp.toFixed(2)), 113.09);
    assert.equal(s2[1].action, 'CLOSE');
    assert.equal(Number(s2[1].price.toFixed(2)), 113.09);
    const sim = testerMath.simulateSignals('CoverAll', [...s0, ...s1, ...s2], {
        symbol: 'XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01,
        spreadPips: 59, slippagePips: 70, commissionPerLot: 5, swapPerLotPerDay: 100, swapTzOffsetSec: 0,
    });
    assert.equal(sim.closedChains[0].rawGrossPnL, 13.09);
    assert.equal(sim.closedChains[0].feesTotal, 3.09);
    assert.equal(sim.closedChains[0].netPnL, 10, 'TP exit must net full original $10.00 profit after all fees!');

    // BE TP coverage: BE armed -> TP shifts to entry + 2.09 (same day), net P&L = $0.00
    const ovBe = tpOv.createBarTpOverride({ tpMode: 'auto', slMode: 'auto', coverFeesInTp: true, coverBeTp: true }, feeCtx);
    const b0 = ovBe.onBar({ time: t0, open: 100, high: 101, low: 99, close: 100 }, [{ time: t0, action: 'BUY', chainId: 'B1', price: 100, sl: 90, tp: 110, tag: 'TL_TOUCH_BUY', symbol: 'XAUUSD' }], 0);
    const b1 = ovBe.onBar({ time: t0 + 300_000, open: 99, high: 100.5, low: 98, close: 99 }, [{ time: t0 + 300_000, action: 'UPDATE_TP', chainId: 'B1', sl: 90, tp: 100, tag: 'BE_TP_AT_START' }], 1);
    assert.equal(Number(b1[0].tp.toFixed(2)), 102.09);
    const b2 = ovBe.onBar({ time: t0 + 600_000, open: 101, high: 102.2, low: 100.5, close: 102.1 }, [{ time: t0 + 600_000, action: 'CLOSE', chainId: 'B1', price: 100, tag: 'TL_BE_TP' }], 2);
    assert.equal(b2[0].action, 'CLOSE');
    assert.equal(Number(b2[0].price.toFixed(2)), 102.09);
    const simBe = testerMath.simulateSignals('CoverBe', [...b0, ...b1, ...b2], {
        symbol: 'XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01,
        spreadPips: 59, slippagePips: 70, commissionPerLot: 5, swapPerLotPerDay: 100, swapTzOffsetSec: 0,
    });
    assert.equal(simBe.closedChains[0].netPnL, 0, 'fee-covered BE TP must exit at exact $0.00 net');

    // RunCache key separates coverFeesInTp toggles and feeCtx
    assert.notEqual(
        runCache.policyKey({ coverFeesInTp: false }, feeCtx),
        runCache.policyKey({ coverFeesInTp: true, coverSpread: true, coverSwap: true }, feeCtx),
    );
    assert.notEqual(
        runCache.policyKey({ coverFeesInTp: true, coverSwap: true }, feeCtx),
        runCache.policyKey({ coverFeesInTp: true, coverSwap: false }, feeCtx),
    );
});
