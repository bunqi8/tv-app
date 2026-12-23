import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BD = require('../public/features/indicator_strategy/broker_defaults.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');
const CM = require('../public/features/indicator_strategy/chain_math.js');
const HP = require('../public/features/indicator_strategy/headless_pine.js');
const SPUI = require('../public/features/indicator_strategy/strategy_panel_ui.js');

test('resolveBrokerDefaults matches MT5 XAU/FX/BTC and live MT5 specs', () => {
    const xau = BD.resolveBrokerDefaults('DERIV:XAUUSD', {
        mt5Spec: { contract_size: 100, min_lot: 0.01, lot_step: 0.01, digits: 2, point: 0.01 },
        account: { leverage: 100, currency: 'USD', commissionPerLot: 5 },
        liveQuote: { bid: 3590.10, ask: 3590.35 },
    });
    assert.equal(xau.broker, 'mt5');
    assert.equal(xau.contractSize, 100);
    assert.equal(xau.minLot, 0.01);
    assert.equal(xau.defaultLots, 0.01);
    assert.equal(xau.currency, 'USD');
    assert.equal(xau.curSym, '$');
    assert.equal(xau.commissionPerLot, 5);
    assert.equal(xau.spreadPips, 25);
    assert.ok(xau.summaryText.includes('DERIV') && xau.summaryText.includes('100/lot') && xau.summaryText.includes('USD'));

    const fx = BD.resolveBrokerDefaults('EURUSD', {});
    assert.equal(fx.contractSize, 100000);
    assert.equal(fx.pipUnit, 0.0001);

    const btc = BD.resolveBrokerDefaults('DERIV:BTCUSD', {});
    assert.equal(btc.contractSize, 1);
    assert.equal(btc.defaultLots, 0.01);
});

test('resolveBrokerDefaults matches Fyers Equity, F&O lot size, and MCX multiplier', () => {
    const eq = BD.resolveBrokerDefaults('NSE:RELIANCE-EQ', {
        fyersSpec: { symbol: 'NSE:RELIANCE-EQ', exchange: 'NSE', min_lot: 1, lot_step: 1, tick_size: 0.05, leverage: 5, source: 'fyers_indus_multiSymbols' },
    });
    assert.equal(eq.broker, 'fyers');
    assert.equal(eq.currency, 'INR');
    assert.equal(eq.curSym, '₹');
    assert.equal(eq.contractSize, 1);
    assert.equal(eq.minLot, 1);
    assert.equal(eq.defaultLots, 1);
    assert.equal(eq.lotUnitLabel, 'qty');

    const fo = BD.resolveBrokerDefaults('NSE:NIFTY26DEC24500CE', {
        fyersSpec: { symbol: 'NSE:NIFTY26DEC24500CE', exchange: 'NSE', min_lot: 75, lot_step: 75, tick_size: 0.05, source: 'fyers_indus_multiSymbols' },
    });
    assert.equal(fo.contractSize, 1);
    assert.equal(fo.minLot, 75);
    assert.equal(fo.lotStep, 75);
    assert.equal(fo.defaultLots, 75);
    assert.ok(fo.summaryText.includes('Lot 75'));

    const mcx = BD.resolveBrokerDefaults('MCX:CRUDEOIL26DECFUT', {
        fyersSpec: { symbol: 'MCX:CRUDEOIL26DECFUT', exchange: 'MCX', min_lot: 1, lot_step: 1, qty_multiplier: 100, tick_size: 1, source: 'fyers_indus_multiSymbols' },
    });
    assert.equal(mcx.contractSize, 100);
    assert.equal(mcx.currency, 'INR');
    assert.equal(mcx.lotUnitLabel, 'lots');
});

test('roundToLotStep clamps to min, step, and maxLot accurately', () => {
    assert.equal(BD.roundToLotStep(0.014, 0.01, 0.01, 100), 0.01);
    assert.equal(BD.roundToLotStep(0.026, 0.01, 0.01, 100), 0.03);
    assert.equal(BD.roundToLotStep(110, 75, 75, 1800), 75);
    assert.equal(BD.roundToLotStep(190, 75, 75, 1800), 225);
    assert.equal(BD.roundToLotStep(5000, 75, 75, 1800), 1800);
});

test('Sequential mode never lets skipped deterministic chain CLOSE kill unrelated open chain', () => {
    const t0 = Date.UTC(2026, 11, 1);
    const sigs = [
        { time: t0, action: 'BUY', chainId: 'TLB_aaa', price: 3500, tag: 'entry_a' },
        { time: t0 + 60000, action: 'BUY', chainId: 'TLB_bbb', price: 3510, tag: 'entry_b_skipped' },
        { time: t0 + 120000, action: 'CLOSE', chainId: 'TLB_bbb', price: 3505, tag: 'close_b_ignored' },
        { time: t0 + 180000, action: 'CLOSE', chainId: 'TLB_aaa', price: 3520, tag: 'close_a_real' },
    ];
    const seq = TM.simulateSignals('TLB Test', sigs, { allowConcurrentChains: false, symbol: 'DERIV:XAUUSD', fixedLots: 0.01 });
    assert.equal(seq.closedChains.length, 1);
    assert.equal(seq.closedChains[0].chainId, 'TLB_aaa');
    assert.equal(seq.closedChains[0].netPnL, 20); // (3520 - 3500) * 0.01 * 100

    const con = TM.simulateSignals('TLB Test', sigs, { allowConcurrentChains: true, maxConcurrentChains: 2, symbol: 'DERIV:XAUUSD', fixedLots: 0.01 });
    assert.equal(con.closedChains.length, 2);
});

test('Overlapping applyChainPolicy allows leg-2 re-entry on open chain B even when activeChainId is A at max cap', () => {
    const cfg = { chainMode: 'concurrent', maxConcurrentChains: 2, reverseOnOpposite: false };
    const st = { openLegs: 2, openSide: 'BUY', activeChainId: 'TLB_a', openChainIds: new Set(['TLB_a', 'TLB_b']), openChainsCount: 2, nextChainSeq: 3 };
    assert.equal(CM.applyChainPolicy(cfg, { action: 'BUY', chainId: 'TLB_b', tag: 'leg2' }, st).length, 1);
    assert.equal(CM.applyChainPolicy(cfg, { action: 'BUY', chainId: 'TLB_c', tag: 'blocked_new' }, st).length, 0);
    assert.equal(CM.applyChainPolicy(cfg, { action: 'CLOSE', chainId: 'TLB_c', tag: 'ignored' }, st).length, 0);
    assert.equal(CM.applyChainPolicy(cfg, { action: 'CLOSE', chainId: 'TLB_b', tag: 'ok' }, st).length, 1);
});

test('simulateSignals applies broker spreadPips symmetrically (1:1 PaperTrading parity)', () => {
    const t0 = Date.UTC(2026, 11, 1);
    const sigs = [
        { time: t0, action: 'BUY', chainId: 'X_1', price: 3500, tag: 'in' },
        { time: t0 + 60000, action: 'CLOSE', chainId: 'X_1', price: 3510, tag: 'out' },
    ];
    // 100 pips * 0.01 = $1.00 spread -> entry 3500.50, exit 3509.50 -> diff 9.00 * 0.01 * 100 = $9.00
    const res = TM.simulateSignals('SpreadTest', sigs, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, spreadPips: 100, pipUnit: 0.01 });
    assert.equal(res.closedChains[0].netPnL, 9);
    assert.equal(res.config.spreadPips, 100);
});

test('PineJS.Std.n returns bar index and strategy_panel_ui hides Paper subtools & renders Broker Spec chip', () => {
    const bars = [{ time: 1700000000000, open: 100, high: 101, low: 99, close: 100.5, volume: 10 }, { time: 1700000300000, open: 100.5, high: 102, low: 100, close: 101, volume: 12 }];
    const ctx = HP.createPineContext(bars, 16);
    const pjs = HP.createPineJS();
    ctx._resetBar(0);
    assert.equal(pjs.Std.n(ctx), 0);
    ctx._resetBar(1);
    assert.equal(pjs.Std.n(ctx), 1);

    const cssSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(cssSrc.includes('#tv-dock-slot-paper.tv-pst-open .tv-bp-subtools { display:none !important; }'));
    const html = SPUI.renderPanelHtml({
        includeTopBar: true, runMode: 'backtest', srcMode: 'tv_chart', isTvOnly: true, chartStudy: {}, isReplayActive: false,
        comboOk: true, boundLbl: '', opts: { initialCapital: 100000, fixedLots: 75, commissionPerLot: 20, spreadPips: 0, inputs: {} },
        allScriptInputs: [], scriptInputs: [], isTemp: true, locked: true, curMode: 'sequential', maxPar: 5,
        legendTxt: '+ Start', spanTxt: 'TV · 10K bars', rangeBtnsHtml: '', tfOptsHtml: '', actionBtnsHtml: '',
        isLiveOrRep: false, chainsKpi: '10', wr: '50.0%', pf: '1.80', netProfit: 1200, hasSim: true,
        lockLabel: 'Locked', statusText: 'Ready',
        brokerDefaults: BD.resolveBrokerDefaults('NSE:NIFTY26DEC24500CE', { fyersSpec: { symbol: 'NSE:NIFTY26DEC24500CE', exchange: 'NSE', min_lot: 75, lot_step: 75, tick_size: 0.05, source: 'fyers_indus_multiSymbols' } }),
    });
    assert.ok(html.includes('FYERS · Lot 75 · Step 75 · INR'));
    assert.ok(html.includes('Order Qty (min 75)'));
    assert.ok(html.includes('Apply &amp; Re-run'));
});

test('strategy_panel_ui syncProgress tracks busy/done/error cleanly and runner emits progress in both load & stream loops', () => {
    const busy = SPUI.syncProgress(35, '1/3 Reading 2018 · DERIV:XAUUSD 5 (78%)…', { busy: true });
    assert.equal(busy.busy, true);
    assert.equal(busy.done, false);
    assert.equal(busy.error, false);
    assert.equal(busy.pct, 35);
    assert.ok(busy.startedAt > 0);

    const err = SPUI.syncProgress(0, 'No cached bars', { error: true });
    assert.equal(err.busy, false);
    assert.equal(err.error, true);

    const done = SPUI.syncProgress(100, '✓ Done · 1,115,545 bars', { done: true });
    assert.equal(done.busy, false);
    assert.equal(done.done, true);
    assert.equal(done.pct, 100);

    // Clear auto-hide timer cleanly so Node exits immediately
    const idle = SPUI.syncProgress(0, '');
    assert.equal(idle.busy, false);
    assert.equal(idle.done, false);
    assert.equal(idle.error, false);

    const runnerSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/runner.js'), 'utf8');
    assert.ok(runnerSrc.includes("'stream', new Date(cTo * 1000).getUTCFullYear()"));
    assert.ok(runnerSrc.includes("'load', new Date(cTo * 1000).getUTCFullYear()"));

    const brSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(brSrc.includes('root.TVStrategyPanelUI?.syncProgress?.(pct, label, meta)'));
    assert.ok(brSrc.includes('if (!finishedOk && !isCancelled()) setProgress(0);'), 'must not wipe completion banner in finally');

    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(pstSrc.includes('root.TVStrategyPanelUI?.ensureProgressMount?.(slot)'));
});
