import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_IND_ROOT = path.resolve(ROOT, '..', 'local-indicators');

const syncCore = require(path.join(ROOT, 'public/features/local_folder_sync/sync_core.js'));
const chainMath = require(path.join(ROOT, 'public/features/indicator_strategy/chain_math.js'));
const headlessPine = require(path.join(ROOT, 'public/features/indicator_strategy/headless_pine.js'));

function makeBar(i, o, h, l, c) {
    return { time: 1700000000000 + i * 60000, open: o, high: h, low: l, close: c, volume: 100 };
}

test('sync_core.parseScriptMeta and isStrategyScript accept Buy-only (BUY+CLOSE) and reject orphan BUY', () => {
    const buyOnly = `({ name: "Long Only", metainfo: { id: "LongOnly@tv-basicstudies-1", description: "Long Only" }, constructor: function() { this.signals = () => [{ action: "BUY" }, { action: "CLOSE" }]; } })`;
    const orphanBuy = `({ name: "Bad Strat", metainfo: { id: "Bad@tv-basicstudies-1", description: "Bad Strat" }, constructor: function() { this.signals = () => [{ action: "BUY" }]; } })`;
    const m1 = syncCore.parseScriptMeta(buyOnly);
    assert.equal(m1.ok, true);
    assert.equal(m1.isStrategy, true);
    assert.equal(syncCore.parseScriptMeta(orphanBuy).ok, false);

    const ciCode = fs.readFileSync(path.join(ROOT, 'public/custom_indicators.js'), 'utf8');
    const sb = { window: null, localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null }, console, Blob: globalThis.Blob, URL: globalThis.URL, document: { createElement: () => ({ click() {} }), body: { appendChild() {}, removeChild() {} } } };
    sb.window = sb;
    vm.runInNewContext(ciCode, sb);
    assert.equal(sb.isStrategyScript(buyOnly), true);
    assert.equal(sb.isStrategyScript(orphanBuy), false);
});

test('chain_math.simulateBacktest CLOSE closes only matching chainId in concurrent mode', () => {
    const bars = [
        makeBar(0, 100, 101, 99, 100),
        makeBar(1, 100, 102, 99, 101),
        makeBar(2, 101, 103, 100, 102),
        makeBar(3, 102, 105, 101, 104)
    ];
    const intentsByBar = [
        [{ action: 'BUY', chainId: 'TLB1', sl: 90, tp: 150, tag: 'entry1' }],
        [{ action: 'BUY', chainId: 'TLB2', sl: 92, tp: 150, tag: 'entry2' }],
        [{ action: 'CLOSE', chainId: 'TLB2', tag: 'HA_RED_EXIT' }],
        []
    ];
    const cfg = chainMath.normalizeConfig({ ruleMode: 'hook', execTiming: 'intrabar', chainMode: 'concurrent', warmupBars: 0, fixedLots: 1 });
    const res = chainMath.runBacktestOnBars(cfg, bars, (_b, i) => ({ __intents: intentsByBar[i] || [] }));
    const t2 = res.trades.find((t) => t.chainId === 'TLB2');
    const t1 = res.trades.find((t) => t.chainId === 'TLB1');
    assert.equal(t2.reason, 'HA_RED_EXIT');
    assert.equal(t2.exitTime, bars[2].time);
    assert.equal(t1.reason, 'end_of_bars');
    assert.equal(t1.exitTime, bars[3].time);
});

const stratPath = path.join(LOCAL_IND_ROOT, 'strategies/TrendlineBreaksHAStrategy.js');
const panePath = path.join(LOCAL_IND_ROOT, 'indicators/HeikinAshiPane.js');
const hasLocalScripts = fs.existsSync(stratPath) && fs.existsSync(panePath);

test('TrendlineBreaksHAStrategy & HeikinAshiPane: HA parity, zero-lookahead, cumulative 1:1 TP, SL cancel, Sequential vs Overlapping', { skip: !hasLocalScripts }, () => {
    const stratCode = fs.readFileSync(stratPath, 'utf8');
    const paneCode = fs.readFileSync(panePath, 'utf8');

    const mStrat = syncCore.parseScriptMeta(stratCode);
    const mPane = syncCore.parseScriptMeta(paneCode);
    assert.equal(mStrat.ok, true);
    assert.equal(mStrat.isStrategy, true);
    assert.equal(mPane.ok, true);
    assert.equal(mPane.isStrategy, false);

    // Build deterministic bars with pivot low len=3 at bar 3 (low=100), confirmed strictly at bar 6
    const raw = [
        [120, 121, 118, 119], // 0
        [119, 120, 114, 115], // 1
        [115, 116, 108, 109], // 2
        [109, 110, 100, 107], // 3 <- pivot low = 100
        [107, 112, 106, 111], // 4
        [111, 113, 108, 110], // 5
        [110, 111, 106, 107], // 6 <- confirmBar (bearish HA arms immediately!)
        [107, 115, 106, 114], // 7 <- HA green -> BUY @ real close 114 (entryLow = 106), R1 = 14, TP = 128
        [107, 108, 105, 106], // 8 <- HA red (haC=106.5 < haO≈109.7) BUT close=106 is NOT < entryLow(106) -> HOLD!
        [106, 107, 101, 102], // 9 <- HA red AND close=102 < entryLow(106) -> TEMP EXIT @ 102 (realizedPnL = -12)
        [105, 120, 105, 119], // 10 <- HA green -> RE-ENTRY @ 119 (new entryLow = 105), rem = 14-(-12)=26 -> TP = 145
        [119, 146, 118, 144], // 11 <- real high 146 >= TP 145 -> TL_TP_1R @ 145 (net setup = -12 + 26 = +14 = +1R!)
        [144, 145, 120, 121], // 12 <- post-TP red should NOT re-enter same line
        [121, 140, 121, 139]  // 13 <- post-TP green should NOT re-enter same line
    ];
    const bars = raw.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3]));

    // 1. Verify exact HA formula parity in HeikinAshiPane.js
    const PineJS = headlessPine.createPineJS();
    const paneObj = headlessPine.compileScript(paneCode, PineJS);
    const paneInst = new paneObj.constructor();
    const ctxP = headlessPine.createPineContext(bars);
    paneInst.init(ctxP, () => undefined);
    let refO = NaN, refC = NaN;
    for (let i = 0; i < bars.length; i++) {
        ctxP._resetBar(i);
        const out = paneInst.main(ctxP, () => undefined);
        const b = bars[i];
        const hc = (b.open + b.high + b.low + b.close) / 4;
        const ho = (Number.isFinite(refO) && Number.isFinite(refC)) ? (refO + refC) / 2 : (b.open + b.close) / 2;
        const hh = Math.max(b.high, ho, hc);
        const hl = Math.min(b.low, ho, hc);
        assert.ok(Math.abs(out[0] - ho) < 1e-9);
        assert.ok(Math.abs(out[1] - hh) < 1e-9);
        assert.ok(Math.abs(out[2] - hl) < 1e-9);
        assert.ok(Math.abs(out[3] - hc) < 1e-9);
        refO = ho; refC = hc;
    }

    // 2. Verify Strategy: zero lookahead, entry1, HA red exit, cumulative 1:1 TP re-entry, TP close, no post-TP entries
    const res1 = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', bars, {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential', in_rrRatio: 1.0 }
    });
    assert.equal(res1.ok, true);
    const sigs = res1.signals;
    assert.ok(sigs.every((s) => s.time > bars[6].time), 'Zero lookahead: no signal on/before confirmBar');
    assert.equal(sigs.length, 4, `Expected 4 signals (BUY, HA_RED_EXIT, REENTRY, TP), got: ${JSON.stringify(sigs)}`);
    assert.equal(sigs[0].action, 'BUY');
    assert.equal(sigs[0].price, 114);
    assert.equal(sigs[0].sl, 100);
    assert.equal(sigs[0].tp, 128);
    assert.equal(sigs[1].action, 'CLOSE_LEG');
    assert.equal(sigs[1].tag, 'HA_RED_EXIT');
    assert.equal(sigs[1].time, bars[9].time, 'Bar 8 (HA red, close >= entryLow) must hold; bar 9 (< entryLow) exits');
    assert.equal(sigs[1].price, 102);
    assert.equal(sigs[2].action, 'BUY');
    assert.equal(sigs[2].tag, 'HA_GREEN_REENTRY');
    assert.equal(sigs[2].price, 119);
    assert.equal(sigs[2].tp, 145); // 119 + (14 - (-12)) = 145 -> exact cumulative +1R!
    assert.equal(sigs[3].action, 'CLOSE');
    assert.equal(sigs[3].tag, 'TL_TP_1R');
    assert.equal(sigs[3].price, 145);

    // 2b. Verify tester_math groups multi-leg HA_RED_EXIT -> re-entry -> TP into ONE chain!
    const testerMath = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));
    const simMulti = testerMath.simulateSignals('TLB', sigs, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, initialCapital: 100000, contractSize: 1 });
    assert.equal(simMulti.closedChains.length, 1, 'All legs of one trendline must stay in ONE chain');
    assert.equal(simMulti.closedChains[0].entries.length, 2);
    assert.equal(simMulti.closedChains[0].exits.length, 2);
    assert.equal(simMulti.closedChains[0].avgEntryPrice, 119, 'avgEntryPrice on re-entry must reflect open leg, not closed leg');
    assert.equal(simMulti.closedChains[0].netPnL, 0.14, 'Cumulative net = (-12 + 26) * 0.01 = +0.14');
    assert.equal(simMulti.closedChains[0].outcomeTag, 'TL_TP_1R');

    // 2c. Verify flat SL after CLOSE_LEG emits CLOSE TL_SL and closes chain without fake extra fill
    const rawFlatSl = raw.slice(0, 10).concat([
        [102, 103, 99, 101] // 10: flat after HA_RED_EXIT, wick breaches SL 100
    ]);
    const resFlatSl = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', rawFlatSl.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3])), {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential' }
    });
    assert.equal(resFlatSl.signals.length, 3);
    assert.equal(resFlatSl.signals[1].action, 'CLOSE_LEG');
    assert.equal(resFlatSl.signals[2].action, 'CLOSE');
    assert.equal(resFlatSl.signals[2].tag, 'TL_SL');
    const simFlatSl = testerMath.simulateSignals('TLB', resFlatSl.signals, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, initialCapital: 100000, contractSize: 1 });
    assert.equal(simFlatSl.closedChains.length, 1);
    assert.equal(simFlatSl.openChains.length, 0);
    assert.equal(simFlatSl.closedChains[0].exits.length, 1, 'Flat SL must not invent a fake second exit fill');
    assert.equal(simFlatSl.closedChains[0].outcomeTag, 'TL_SL');
    assert.equal(simFlatSl.closedChains[0].netPnL, -0.12);

    // 2d. Verify green trendline (pivot high) SHORT exact mirror reverse!
    const rawShort = raw.map(([o, h, l, c]) => [250 - o, 250 - l, 250 - h, 250 - c]);
    const shortBars = rawShort.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3]));
    const resShort = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', shortBars, {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential', in_rrRatio: 1.0 }
    });
    assert.equal(resShort.ok, true);
    const sSigs = resShort.signals;
    assert.equal(sSigs.length, 4, `Expected 4 SHORT signals, got: ${JSON.stringify(sSigs)}`);
    assert.ok(sSigs[0].chainId.startsWith('TLBS_'));
    assert.equal(sSigs[0].action, 'SELL');
    assert.equal(sSigs[0].price, 136); // 250 - 114
    assert.equal(sSigs[0].sl, 150);    // 250 - 100
    assert.equal(sSigs[0].tp, 122);    // 250 - 128
    assert.equal(sSigs[1].action, 'CLOSE_LEG');
    assert.equal(sSigs[1].tag, 'HA_GREEN_EXIT');
    assert.equal(sSigs[1].time, shortBars[9].time, 'Bar 8 (HA green, close <= entryHigh) holds; bar 9 (> entryHigh) exits');
    assert.equal(sSigs[1].price, 148);
    assert.equal(sSigs[2].action, 'SELL');
    assert.equal(sSigs[2].tag, 'HA_RED_REENTRY');
    assert.equal(sSigs[2].price, 131);
    assert.equal(sSigs[2].tp, 105);
    assert.equal(sSigs[3].action, 'CLOSE');
    assert.equal(sSigs[3].tag, 'TL_TP_1R');
    assert.equal(sSigs[3].price, 105);
    const simShort = testerMath.simulateSignals('TLB_S', sSigs, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, initialCapital: 100000, contractSize: 1 });
    assert.equal(simShort.closedChains.length, 1);
    assert.equal(simShort.closedChains[0].direction, 'SHORT');
    assert.equal(simShort.closedChains[0].entries.length, 2);
    assert.equal(simShort.closedChains[0].exits.length, 2);
    assert.equal(simShort.closedChains[0].netPnL, 0.14);

    // 2e. buildResultsFromPaperAccount merges closed leg + open re-entry leg under one chainId
    const mergedPaper = testerMath.buildResultsFromPaperAccount(
        'TLB',
        { id: 'paper_1', initialBalance: 100000 },
        [{ symbol: 'DERIV:XAUUSD', type: 'BUY', lots: 0.01, open_price: 119, profit: 5, ts: bars[10].time, comment: '[STRAT:TLB_m1] HA_GREEN_REENTRY' }],
        [{ symbol: 'DERIV:XAUUSD', type: 'BUY', lots: 0.01, open_price: 114, close_price: 102, profit: -12, open_ts: bars[7].time, close_ts: bars[9].time, comment: '[STRAT:TLB_m1] HA_RED_EXIT' }],
        { symbol: 'DERIV:XAUUSD', contractSize: 1 }
    );
    assert.equal(mergedPaper.closedChains.length, 0);
    assert.equal(mergedPaper.openChains.length, 1);
    assert.equal(mergedPaper.openChains[0].entries.length, 2);
    assert.equal(mergedPaper.openChains[0].exits.length, 1);
    assert.equal(mergedPaper.openChains[0].netPnL, -12);
    assert.equal(mergedPaper.openChains[0].unrealizedPnL, 5);

    // 3. Same-bar SL & TP collision resolves to SL first + flat SL cancel check
    const rawSLTP = raw.slice(0, 8).concat([
        [114, 150, 99, 130] // 8: hits BOTH high>=128 AND low<=100 -> must close TL_SL @ 100!
    ]);
    const resSLTP = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', rawSLTP.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3])), {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential' }
    });
    assert.equal(resSLTP.signals[1].tag, 'TL_SL');
    assert.equal(resSLTP.signals[1].price, 100);

    // 3b. SHORT same-bar SL & TP collision resolves to SL first + flat SL cancel
    const rawShortSLTP = rawShort.slice(0, 8).concat([[136, 151, 100, 120]]);
    const resShortSLTP = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', rawShortSLTP.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3])), {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential' }
    });
    assert.equal(resShortSLTP.signals[1].tag, 'TL_SL');
    assert.equal(resShortSLTP.signals[1].price, 150);

    // 4. Flat SL cancel (never even enters if low touches SL while waiting flat)
    const rawCancel = raw.slice(0, 7).concat([
        [107, 108, 99.5, 105], // 7: low <= 100 cancels setup while flat
        [105, 116, 105, 115]   // 8: HA green must NOT enter cancelled line
    ]);
    const resCancel = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', rawCancel.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3])), {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential' }
    });
    assert.equal(resCancel.signals.length, 0);

    // 5. Sequential vs Overlapping mode with TWO confirmed pivot lows while setup #1 is still active
    const rawTwo = [
        [120, 121, 118, 119], // 0
        [119, 120, 114, 115], // 1
        [115, 116, 108, 109], // 2
        [109, 110, 100, 107], // 3 <- PL1 = 100 (confirmed @ 6)
        [107, 112, 106, 111], // 4
        [111, 113, 108, 110], // 5
        [110, 111, 106, 107], // 6 <- confirm PL1 (TLB1)
        [107, 115, 106, 114], // 7 <- TLB1 BUY @ 114 (SL 100, TP 128)
        [114, 115, 109, 110], // 8
        [110, 111, 103, 107], // 9 <- PL2 = 103 (confirmed @ 12)
        [107, 112, 106, 111], // 10
        [111, 114, 108, 113], // 11
        [107, 108, 104, 105], // 12 <- confirm PL2 (TLB2, haC=106 < haO≈109.7 -> HA bearish, arms TLB2!)
        [106, 118, 106, 117]  // 13 <- HA green: Overlapping enters TLB2 too; Sequential does NOT
    ];
    const twoBars = rawTwo.map((r, i) => makeBar(i, r[0], r[1], r[2], r[3]));
    const seqRes = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', twoBars, {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential' }
    });
    const ovlRes = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', twoBars, {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Overlapping', in_maxOverlap: 5 }
    });
    const seqChains = Array.from(new Set(seqRes.signals.map((s) => s.chainId)));
    const ovlChains = Array.from(new Set(ovlRes.signals.map((s) => s.chainId))).sort();
    const pl1Cid = 'TLB_' + Math.floor(twoBars[3].time / 1000).toString(36);
    const pl2Cid = 'TLB_' + Math.floor(twoBars[9].time / 1000).toString(36);
    const ph1Cid = 'TLBS_' + Math.floor(twoBars[8].time / 1000).toString(36);
    assert.deepEqual(seqChains, [pl1Cid]);
    assert.deepEqual(ovlChains, [ph1Cid, pl1Cid, pl2Cid].sort());

    // Left-scroll reload determinism: prepending earlier history keeps identical chainId for the same pivot low
    const earlierPrefix = Array.from({ length: 10 }, (_, k) => {
        const t = bars[0].time - (10 - k) * 60000;
        const p = 150 - k; // smoothly descending into bar 0 so no synthetic pivot high/low triggers
        return { time: t, open: p, high: p + 1, low: p - 1, close: p, volume: 100 };
    });
    const scrolledRes = headlessPine.runScriptOnBars('Trendline Breaks HA Strategy', earlierPrefix.concat(bars), {
        code: stratCode,
        inputs: { in_length: 3, in_execMode: 'Sequential', in_rrRatio: 1.0 }
    });
    const origPl1Cid = res1.signals[0].chainId;
    const scrolledMatch = scrolledRes.signals.filter((s) => s.time >= bars[6].time);
    assert.equal(scrolledMatch[0].chainId, origPl1Cid);

    // 6. Live forming-bar tick rewind safety: multiple ticks on same bar timestamp must match single call
    const stratObj = headlessPine.compileScript(stratCode, PineJS);
    const tickInst = new stratObj.constructor();
    const tickBars = bars.slice(0, 8);
    const tickCtx = headlessPine.createPineContext(tickBars);
    const getInp = (idx) => ([3, 1.0, 'Atr', 'Sequential', 5, 1.0, false, true])[idx];
    tickInst.init(tickCtx, getInp);
    for (let i = 0; i < 7; i++) { tickCtx._resetBar(i); tickInst.main(tickCtx, getInp); tickInst.signals(); }
    // Simulate 3 intrabar ticks on bar 7 (same time) ending at final bar 7 OHLC
    tickBars[7] = { time: bars[7].time, open: 107, high: 108, low: 101, close: 102 };
    tickCtx._resetBar(7); tickInst.main(tickCtx, getInp); tickInst.signals();
    tickBars[7] = { time: bars[7].time, open: 107, high: 112, low: 101, close: 111 };
    tickCtx._resetBar(7); tickInst.main(tickCtx, getInp); tickInst.signals();
    tickBars[7] = { ...bars[7] };
    tickCtx._resetBar(7); tickInst.main(tickCtx, getInp);
    const tickFinalSigs = tickInst.signals();
    assert.equal(tickFinalSigs.length, 1);
    assert.equal(tickFinalSigs[0].action, 'BUY');
    assert.equal(tickFinalSigs[0].price, 114);
    assert.equal(tickFinalSigs[0].tp, 128);

    // 7. Same-bar SL tick rewind must roll back tentative _recent entry cleanly
    const rwInst = new stratObj.constructor();
    const rwBars = raw.slice(0, 9).map((r, i) => makeBar(i, r[0], r[1], r[2], r[3]));
    const rwCtx = headlessPine.createPineContext(rwBars);
    rwInst.init(rwCtx, getInp);
    for (let i = 0; i < 8; i++) { rwCtx._resetBar(i); rwInst.main(rwCtx, getInp); rwInst.signals(); }
    assert.equal(rwInst._recent.length, 0);
    // Tick 1 briefly breaches SL (low=99) -> tentative push into _recent
    rwBars[8] = { time: rwBars[8].time, open: 107, high: 108, low: 99, close: 106 };
    rwCtx._resetBar(8); rwInst.main(rwCtx, getInp); rwInst.signals();
    assert.equal(rwInst._recent.length, 1);
    // Tick 2 recovers above SL (low=105) -> must roll back _recent to 0 and keep setup active!
    rwBars[8] = { time: rwBars[8].time, open: 107, high: 108, low: 105, close: 106 };
    rwCtx._resetBar(8); rwInst.main(rwCtx, getInp); rwInst.signals();
    assert.equal(rwInst._recent.length, 0);
    assert.equal(rwInst._state.active.length, 1);
});
