import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_IND_ROOT = path.resolve(ROOT, '..', 'local-indicators');

const syncCore = require(path.join(ROOT, 'public/features/local_folder_sync/sync_core.js'));
const headlessPine = require(path.join(ROOT, 'public/features/indicator_strategy/headless_pine.js'));
const chainProtocol = require(path.join(ROOT, 'public/features/indicator_strategy/chain_protocol.js'));
const testerMath = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));

const stratPath = path.join(LOCAL_IND_ROOT, 'strategies/TrendlineTouchStrategy.js');
const hasStrat = fs.existsSync(stratPath);
const makeBar = (i, o, h, l, c) => ({ time: 1700000000000 + i * 60000, open: o, high: h, low: l, close: c, volume: 100 });

test('TrendlineTouchStrategy: metadata, standard plots, default-OFF visuals', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    const meta = syncCore.parseScriptMeta(code);
    assert.equal(meta.ok, true);
    assert.equal(meta.isStrategy, true);
    const obj = headlessPine.compileScript(code, headlessPine.createPineJS());
    const stdIds = chainProtocol.STANDARD_PLOTS.map((p) => p.id);
    assert.deepEqual(obj.metainfo.plots.map((p) => p.id), stdIds);
    assert.equal(obj.metainfo.defaults.styles.tv_active_sl.visible, false);
    assert.equal(obj.metainfo.defaults.styles.tv_active_sl.display, 8);
    assert.equal(obj.metainfo.defaults.inputs.in_showLines, false);
    assert.equal(obj.metainfo.defaults.inputs.in_showOriginal, false);
    assert.equal(obj.metainfo.defaults.inputs.in_showStatusCard, false);
    assert.equal(obj.metainfo.defaults.inputs.in_showBreakLabels, false);
});

test('TrendlineTouchStrategy: LONG touch entry, diff TP/SL, earlier touch ignored, and breakeven TP rescue', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    // mult=0 -> flat horizontal line at startPrice=100 so exact math is crystal clear!
    // Pivot low len=3 at bar 3 (low=100, confirmed strictly at bar 6).
    // Bar 5 touches low=100 BEFORE confirmBar -> MUST NOT skip or enter!
    // Bar 7 moves up to high=120 (highestHigh=120 before touch -> diff = 120-100 = 20).
    // Bar 8 touches 100 (low=99, open=115) -> BUY @ 100, TP = 120, SL = 80!
    const raw = [
        [115, 116, 112, 113], // 0
        [113, 114, 108, 109], // 1
        [109, 110, 104, 106], // 2
        [106, 108, 100, 107], // 3 <- pivot low = 100 (startPrice)
        [107, 112, 105, 110], // 4
        [110, 113, 100.5, 112], // 5 <- close to line before confirm (no entry)
        [112, 114, 108, 113], // 6 <- confirmBar (highestHigh = 116)
        [113, 120, 112, 118], // 7 <- new highestHigh = 120 before touch (diff = 20)
        [118, 119, 99.5, 105], // 8 <- FIRST touch after confirm -> BUY @ 100, TP=120, SL=80
        [105, 121, 104, 119], // 9 <- high=121 >= TP=120 -> CLOSE TL_TP @ 120 (+20)
    ];
    const bars = raw.map((r, i) => makeBar(i, ...r));
    const resTp = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', bars, {
        code, inputs: { in_length: 3, in_mult: 0, in_execMode: 'Sequential' },
    });
    assert.equal(resTp.ok, true);
    assert.equal(resTp.signals.length, 2);
    assert.equal(resTp.signals[0].action, 'BUY');
    assert.equal(resTp.signals[0].price, 100);
    assert.equal(resTp.signals[0].tp, 120);
    assert.equal(resTp.signals[0].sl, 80);
    assert.equal(resTp.signals[0].time, bars[8].time);
    assert.equal(resTp.signals[1].action, 'CLOSE');
    assert.equal(resTp.signals[1].tag, 'TL_TP');
    assert.equal(resTp.signals[1].price, 120);

    // Slope > 0 test + Breakeven TP rescue (mult=1 -> linePrice rises above startPrice!)
    const rawSlope = [
        [115, 116, 112, 113], // 0
        [113, 114, 108, 109], // 1
        [109, 110, 104, 106], // 2
        [106, 108, 100, 107], // 3 <- startPrice = 100
        [107, 115, 106, 114], // 4
        [114, 118, 110, 117], // 5
        [117, 125, 115, 124], // 6 <- confirmBar
        [124, 130, 120, 128], // 7 <- highestHigh = 130 (diff = 30!)
    ];
    // Run up to bar 7 first to read exact lineAt(8) from active setup
    const inst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const probeBars = rawSlope.map((r, i) => makeBar(i, ...r));
    const ctx = headlessPine.createPineContext(probeBars);
    const getInp = (i) => [3, 1.0, 'Atr', 'Sequential', 5, false, false, 2500, false, false][i];
    inst.init(ctx, getInp);
    for (let i = 0; i < probeBars.length; i++) { ctx._resetBar(i); inst.main(ctx, getInp); inst.signals(); }
    const s0 = inst._state.active[0];
    const lp8 = s0.startPrice + s0.slope * (8 - s0.pivotBar);
    assert.ok(lp8 > s0.startPrice);
    const beBars = probeBars.concat([
        makeBar(8, 128, 129, lp8 - 1, lp8 + 2),  // touch BUY @ lp8, TP=lp8+30, SL=70
        makeBar(9, lp8 + 1, lp8 + 35, 99, 101),  // hits startPrice=100 BEFORE TP -> moves TP to lp8 (no BE fill same bar!)
        makeBar(10, 101, lp8 + 2, 95, lp8),      // hits moved BE TP @ lp8 -> CLOSE TL_BE_TP!
    ]);
    const resBe = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', beBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential' },
    });
    assert.equal(resBe.signals.length, 3);
    assert.equal(resBe.signals[0].action, 'BUY');
    assert.ok(Math.abs(resBe.signals[0].price - lp8) < 1e-9);
    assert.ok(Math.abs(resBe.signals[0].tp - (lp8 + 30)) < 1e-9);
    assert.ok(Math.abs(resBe.signals[0].sl - 70) < 1e-9);
    assert.equal(resBe.signals[1].action, 'UPDATE_TP');
    assert.ok(Math.abs(resBe.signals[1].tp - lp8) < 1e-9);
    assert.equal(resBe.signals[1].sl, 70);
    assert.equal(resBe.signals[2].action, 'CLOSE');
    assert.equal(resBe.signals[2].tag, 'TL_BE_TP');
    assert.ok(Math.abs(resBe.signals[2].price - lp8) < 1e-9);

    // Same setup hitting SL AFTER TP moved to BE -> executes SL @ 70
    const slBars = beBars.slice(0, 10).concat([makeBar(10, 101, 102, 69, 75)]);
    const resSl = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', slBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential' },
    });
    assert.equal(resSl.signals[2].tag, 'TL_SL');
    assert.equal(resSl.signals[2].price, 70);

    // tester_math handles UPDATE_TP cleanly, carries beTrigger/origTp/beMoved, and records 0 P&L on BE_TP
    assert.equal(resBe.signals[0].beTrigger, 100);
    const simBe = testerMath.simulateSignals('TLT', resBe.signals, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, contractSize: 1 });
    assert.equal(simBe.closedChains.length, 1);
    assert.equal(simBe.closedChains[0].beTrigger, 100);
    assert.equal(simBe.closedChains[0].beMoved, true);
    assert.ok(Math.abs(simBe.closedChains[0].origTp - (lp8 + 30)) < 1e-6);
    assert.ok(Math.abs(simBe.closedChains[0].tp - lp8) < 1e-6);
    assert.equal(simBe.closedChains[0].netPnL, 0);
    assert.equal(simBe.closedChains[0].outcomeTag, 'TL_BE_TP');
});

test('TrendlineTouchStrategy: SHORT mirror reverse + gap open fill + tick rewind safety', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    // Invert the sloped LONG series around 250 for exact green-line SHORT mirror
    const rawLong = [
        [115, 116, 112, 113],
        [113, 114, 108, 109],
        [109, 110, 104, 106],
        [106, 108, 100, 107],
        [107, 115, 106, 114],
        [114, 118, 110, 117],
        [117, 125, 115, 124],
        [124, 130, 120, 128],
    ];
    const inv = ([o, h, l, c]) => [250 - o, 250 - l, 250 - h, 250 - c];
    const shortProbe = rawLong.map((r, i) => makeBar(i, ...inv(r)));
    const inst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const ctx = headlessPine.createPineContext(shortProbe);
    const getInp = (i) => [3, 1.0, 'Atr', 'Sequential', 5, false, false, 2500, false, false][i];
    inst.init(ctx, getInp);
    for (let i = 0; i < shortProbe.length; i++) { ctx._resetBar(i); inst.main(ctx, getInp); inst.signals(); }
    const s0 = inst._state.active[0];
    assert.equal(s0.dir, -1);
    const lp8 = s0.startPrice - s0.slope * (8 - s0.pivotBar);
    const shortBars = shortProbe.concat([
        makeBar(8, 122, lp8 + 1, 121, lp8 - 2),   // touch SELL @ lp8, TP=lp8-30, SL=180
        makeBar(9, lp8 - 1, 151, lp8 - 35, 149),  // hits startPrice=150 before TP -> TP moves to BE
        makeBar(10, 149, 155, lp8 - 2, lp8),      // hits BE TP @ lp8
    ]);
    const resShort = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', shortBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential' },
    });
    assert.equal(resShort.signals.length, 3);
    assert.equal(resShort.signals[0].action, 'SELL');
    assert.ok(resShort.signals[0].chainId.startsWith('TLTS_'));
    assert.ok(Math.abs(resShort.signals[0].price - lp8) < 1e-9);
    assert.ok(Math.abs(resShort.signals[0].tp - (lp8 - 30)) < 1e-9);
    assert.equal(resShort.signals[0].sl, 180);
    assert.equal(resShort.signals[1].action, 'UPDATE_TP');
    assert.equal(resShort.signals[2].tag, 'TL_BE_TP');

    // Gap above green line fills at open (> lp8)
    const gapBars = shortProbe.concat([makeBar(8, lp8 + 5, lp8 + 6, lp8 + 2, lp8 + 3)]);
    const resGap = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', gapBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential' },
    });
    assert.ok(Math.abs(resGap.signals[0].price - (lp8 + 5)) < 1e-9);

    // Tick rewind safety on bar 8: intrabar touch then recovery cancels tentative entry
    const rwBars = shortBars.slice(0, 9);
    const rwInst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const rwCtx = headlessPine.createPineContext(rwBars);
    rwInst.init(rwCtx, getInp);
    for (let i = 0; i < 8; i++) { rwCtx._resetBar(i); rwInst.main(rwCtx, getInp); rwInst.signals(); }
    rwBars[8] = makeBar(8, 122, lp8 + 1, 121, 122);
    rwCtx._resetBar(8); rwInst.main(rwCtx, getInp); rwInst.signals();
    assert.equal(rwInst._state.active[0].inTrade, true);
    rwBars[8] = makeBar(8, 122, lp8 - 2, 121, 122);
    rwCtx._resetBar(8); rwInst.main(rwCtx, getInp);
    assert.equal(rwInst.signals().length, 0);
    assert.equal(rwInst._state.active[0].inTrade, false);
});

test('TrendlineTouchStrategy: new same-side trendline expires untouched older line (keeps running trades alive)', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    // len=2, mult=0 (flat lines):
    // Pivot high #1 at bar 2 (high=200, confirmed bar 4). Never touched!
    // Pivot high #2 at bar 6 (high=175, confirmed bar 8). MUST cancel untouched #1!
    // Bar 9 rises to high=177 -> enters ONLY on #2 (175), NEVER on stale #1 (200)!
    // Pivot high #3 at bar 12 (high=140, confirmed bar 14) while #2 is ALREADY in trade -> MUST NOT cancel #2!
    const raw = [
        [170, 175, 165, 170], // 0
        [170, 180, 168, 178], // 1
        [178, 200, 175, 182], // 2 <- PH #1 = 200
        [182, 185, 160, 165], // 3
        [165, 170, 150, 155], // 4 <- confirm PH #1
        [155, 158, 140, 145], // 5
        [145, 175, 142, 148], // 6 <- PH #2 = 175 (> bar 4 high 170 & bar 5 158 & bar 7 150 & bar 8 138)
        [148, 150, 130, 135], // 7
        [135, 138, 125, 130], // 8 <- confirm PH #2 (cancels untouched PH #1!)
        [130, 177, 128, 155], // 9 <- touches #2 (175) -> SELL #2 @ 175 (diff=175-125=50, TP=125)
        [155, 156, 132, 135], // 10
        [135, 138, 128, 132], // 11
        [132, 140, 130, 134], // 12 <- PH #3 = 140 (while #2 is running!)
        [134, 135, 128, 130], // 13
        [130, 132, 126, 129], // 14 <- confirm PH #3 (#2 MUST stay alive)
        [129, 130, 120, 122], // 15 <- hits #2 TP=125 -> CLOSE TL_TP!
    ];
    const bars = raw.map((r, i) => makeBar(i, ...r));
    const res = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', bars, {
        code, inputs: { in_length: 2, in_mult: 0, in_execMode: 'Overlapping', in_maxOverlap: 5 },
    });
    assert.equal(res.ok, true);
    const sells = res.signals.filter((s) => s.action === 'SELL');
    const closes = res.signals.filter((s) => s.action === 'CLOSE');
    assert.equal(sells.length, 1);
    assert.equal(sells[0].chainId, `TLTS_${Math.floor(bars[6].time / 1000).toString(36)}`);
    assert.equal(sells[0].price, 175);
    assert.equal(closes.length, 1);
    assert.equal(closes[0].tag, 'TL_TP');
    assert.equal(closes[0].chainId, sells[0].chainId);

    // Confirm PH #1 was NOT entered even if price later shoots through 200 after PH #2 replaced it
    const rawOldTouch = raw.slice(0, 9).concat([[130, 205, 128, 195]]);
    const resOld = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', rawOldTouch.map((r, i) => makeBar(i, ...r)), {
        code, inputs: { in_length: 2, in_mult: 0, in_execMode: 'Overlapping', in_maxOverlap: 5 },
    });
    const entrySigs = resOld.signals.filter((s) => s.action === 'SELL');
    assert.equal(entrySigs.length, 1, 'stale PH #1 must NOT enter once PH #2 confirms');
    assert.equal(entrySigs[0].chainId, `TLTS_${Math.floor(bars[6].time / 1000).toString(36)}`);
});

test('TrendlineTouchStrategy: 1:1 R:R TP mode sets exact SL-matching TP distance for LONG and SHORT', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    const rawLong = [
        [115, 116, 112, 113],
        [113, 114, 108, 109],
        [109, 110, 104, 106],
        [106, 108, 100, 107],
        [107, 115, 106, 114],
        [114, 118, 110, 117],
        [117, 125, 115, 124],
        [124, 130, 120, 128],
    ];
    const probeBars = rawLong.map((r, i) => makeBar(i, ...r));
    const inst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const ctx = headlessPine.createPineContext(probeBars);
    const getInp = (i) => [3, 1.0, 'Atr', 'Sequential', 5, false, false, 2500, false, false, '1:1 R:R (match SL distance)'][i];
    inst.init(ctx, getInp);
    for (let i = 0; i < probeBars.length; i++) { ctx._resetBar(i); inst.main(ctx, getInp); inst.signals(); }
    const s0 = inst._state.active[0];
    const lp8 = s0.startPrice + s0.slope * (8 - s0.pivotBar);
    const riskL = lp8 - 70; // startPrice=100, diff=30 => SL=70
    assert.ok(riskL > 30, 'sloped entry must have risk > diff');

    // LONG 1:1 R:R -> TP = lp8 + (lp8 - 70), NOT lp8 + 30
    const longBars = probeBars.concat([
        makeBar(8, 128, 129, lp8 - 1, lp8 + 2),
        makeBar(9, lp8 + 1, lp8 + riskL + 1, lp8, lp8 + riskL),
    ]);
    const resL = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', longBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential', in_tpMode: '1:1 R:R (match SL distance)' },
    });
    assert.equal(resL.signals[0].action, 'BUY');
    assert.ok(Math.abs((resL.signals[0].tp - resL.signals[0].price) - (resL.signals[0].price - resL.signals[0].sl)) < 1e-9);
    assert.equal(resL.signals[1].tag, 'TL_TP');
    assert.ok(Math.abs(resL.signals[1].price - (lp8 + riskL)) < 1e-9);

    // SHORT 1:1 R:R mirror -> TP = lp8S - (180 - lp8S)
    const inv = ([o, h, l, c]) => [250 - o, 250 - l, 250 - h, 250 - c];
    const shortProbe = rawLong.map((r, i) => makeBar(i, ...inv(r)));
    const instS = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const ctxS = headlessPine.createPineContext(shortProbe);
    instS.init(ctxS, getInp);
    for (let i = 0; i < shortProbe.length; i++) { ctxS._resetBar(i); instS.main(ctxS, getInp); instS.signals(); }
    const sS = instS._state.active[0];
    const lp8S = sS.startPrice - sS.slope * (8 - sS.pivotBar);
    const shortBars = shortProbe.concat([
        makeBar(8, 122, lp8S + 1, 121, lp8S - 2),
    ]);
    const resS = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', shortBars, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential', in_tpMode: '1:1 R:R (match SL distance)' },
    });
    assert.equal(resS.signals[0].action, 'SELL');
    assert.ok(Math.abs((resS.signals[0].price - resS.signals[0].tp) - (resS.signals[0].sl - resS.signals[0].price)) < 1e-9);

    // Verify BE rescue still preserves 1:1 origTp
    const beS = shortBars.concat([makeBar(9, lp8S - 1, 151, lp8S - 5, 149)]);
    const resBeS = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', beS, {
        code, inputs: { in_length: 3, in_mult: 1.0, in_execMode: 'Sequential', in_tpMode: '1:1 R:R (match SL distance)' },
    });
    const simBeS = testerMath.simulateSignals('TLT', resBeS.signals, { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, contractSize: 1 });
    assert.equal(simBeS.openChains[0].beMoved, true);
    assert.ok(Math.abs((resBeS.signals[0].price - simBeS.openChains[0].origTp) - (resBeS.signals[0].sl - resBeS.signals[0].price)) < 1e-6);
});

test('TrendlineTouchStrategy: split same-side line shifts BE trigger only when no opposite line confirmed since entry + draws pivot->confirm dot/tail', { skip: !hasStrat }, () => {
    const code = fs.readFileSync(stratPath, 'utf8');
    // len=2, mult=0:
    // PH #1 at bar 2 (H=200, confirmed bar 4).
    // Bar 5 touches 200? No, keep bar 5 low=160, high=195; make bar 5 H=201? Wait: if bar 5 touches 200, entry=200 (then no lower PH > 200!).
    // Use sloped green line (mult=1) OR enter lower: PH #1 at bar 2 (H=200, confirms bar 4), mult=2 so line drops to 160 by bar 5!
    // Even simpler: use explicit mult=0? No, for SHORT entry < PH2 < PH1 we need a downward-sloping line:
    // PH #1 = 200 @ bar 2 (confirmed bar 4). With slope > 0, line drops below 180 by bar 5 -> entry @ ~160 (< 180 < 200)!
    // Then PH #2 = 180 @ bar 6 (confirmed bar 8) while NO red line confirmed after bar 5 -> beTrigger shifts 200 -> 180!
    const raw = [
        [170, 175, 165, 170], // 0
        [175, 185, 170, 180], // 1
        [185, 200, 180, 190], // 2 <- PH #1 = 200
        [185, 188, 140, 145], // 3 (strong ATR for slope)
        [145, 155, 130, 135], // 4 <- confirm PH #1 (slope drops line!)
        [135, 195, 130, 150], // 5 <- touch line? Let's compute exact lp5 first
        [150, 180, 145, 160], // 6 <- PH #2 = 180 (> bar 4 H 155, > bar 7 H 160, > bar 8 H 158; wait > bar 5 H -> keep bar 5 H below 180 or probe exact lp5!)
    ];
    // Probe with mult=1.5 to verify entryPrice < 180 < 200
    const base = [
        [170, 175, 165, 170], // 0
        [175, 185, 170, 180], // 1
        [185, 200, 180, 190], // 2 <- PH #1 = 200
        [185, 188, 140, 145], // 3
        [145, 150, 135, 140], // 4 <- confirm PH #1 (bar 4 L=135)
    ];
    const probe = base.map((r, i) => makeBar(i, ...r));
    const inst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
    const ctx = headlessPine.createPineContext(probe);
    const getInp = (i) => [2, 1.5, 'Atr', 'Overlapping', 5, true, false, 2500, true, false][i];
    inst.init(ctx, getInp);
    for (let i = 0; i < probe.length; i++) { ctx._resetBar(i); inst.main(ctx, getInp); inst.signals(); }
    const s0 = inst._state.active[0];
    const lp5 = s0.startPrice - s0.slope * (5 - s0.pivotBar);
    assert.ok(lp5 < 175 && lp5 > 130, `expected lp5 between 130 and 175, got ${lp5}`);
    // Notice bar 4 had L=135 (< bar 2 L=180, bar 3 L=140). Avoid making bar 4 a PL by giving bar 5 L=130!
    // Build full series where bar 5 enters SHORT @ lp5, bar 6 is PH #2 = 180 (strictly highest of 4,5,7,8), NO PL confirms in 6..8 (set bar 6,7,8 lows descending or keep bar 5 L=130 & bar 6 L=131 & bar 7 L=132 & bar 8 L=133).
    const splitRaw = base.concat([
        [140, lp5 + 1, 130, 145], // 5 <- SELL @ lp5 (< 175); L=130 prevents bar 4 PL
        [145, 180, 125, 150],     // 6 <- PH #2 = 180; L=125 prevents bar 5 PL
        [150, 160, 120, 140],     // 7 <- L=120 prevents bar 6 PL
        [140, 158, 115, 135],     // 8 <- confirm PH #2 = 180! L=115 prevents bar 7 PL (NO red line confirmed since entry!)
        [135, 181, 134, 155],     // 9 <- hits shifted beTrigger = 180 (< 200!) -> UPDATE_TP to lp5
        [155, 160, lp5 - 2, lp5], // 10 <- hits moved BE TP @ lp5 -> CLOSE TL_BE_TP
    ]);
    const splitBars = splitRaw.map((r, i) => makeBar(i, ...r));
    const resSplit = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', splitBars, {
        code, inputs: { in_length: 2, in_mult: 1.5, in_execMode: 'Overlapping', in_maxOverlap: 5 },
    });
    const sellSig = resSplit.signals.find((s) => s.action === 'SELL');
    assert.ok(sellSig, 'expected initial SELL on PH #1');
    const shiftSig = resSplit.signals.find((s) => s.action === 'UPDATE_LEVEL' && s.chainId === sellSig.chainId);
    assert.ok(shiftSig, 'split green line with no red line since entry must emit UPDATE_LEVEL');
    assert.equal(shiftSig.beTrigger, 180);
    assert.equal(shiftSig.tag, 'BE_TRIG_SPLIT');
    const beTpSig = resSplit.signals.find((s) => s.action === 'UPDATE_TP' && s.chainId === sellSig.chainId);
    assert.ok(beTpSig, 'hitting shifted BE trigger 180 must move TP to entry');
    assert.equal(beTpSig.beTrigger, 180);
    const beClose = resSplit.signals.find((s) => s.action === 'CLOSE' && s.chainId === sellSig.chainId);
    assert.equal(beClose?.tag, 'TL_BE_TP');

    // Verify tester_math updates beTrigger on UPDATE_LEVEL WITHOUT falsely flipping beMoved = true
    const simPreHit = testerMath.simulateSignals('TLT', resSplit.signals.filter((s) => s.time <= splitBars[8].time), { symbol: 'DERIV:XAUUSD', fixedLots: 0.01, contractSize: 1 });
    const openC = simPreHit.openChains.find((c) => c.chainId === sellSig.chainId);
    assert.equal(openC.beTrigger, 180);
    assert.equal(openC.beMoved, false);

    // Intervening red line (PL confirmed at bar 7, AFTER entry bar 5) MUST block BE shift on PH #2 (bar 8)!
    const blockedRaw = base.concat([
        [140, lp5 + 1, 100, 145], // 5 <- SELL @ lp5 AND PL = 100 (confirmed at bar 7!)
        [145, 180, 125, 150],     // 6 <- PH #2 = 180
        [150, 160, 120, 140],     // 7 <- confirms PL = 100 (red line AFTER entry!)
        [140, 158, 122, 135],     // 8 <- confirms PH #2 = 180 -> MUST NOT shift BE!
        [135, 181, 134, 155],     // 9 <- hits 180 (still < 200) -> MUST NOT trigger BE!
    ]);
    const resBlocked = headlessPine.runScriptOnBars('Trendline Touch Retest Strategy', blockedRaw.map((r, i) => makeBar(i, ...r)), {
        code, inputs: { in_length: 2, in_mult: 1.5, in_execMode: 'Overlapping', in_maxOverlap: 5 },
    });
    const blockedSell = resBlocked.signals.find((s) => s.action === 'SELL');
    assert.equal(resBlocked.signals.some((s) => s.action === 'UPDATE_LEVEL' && s.chainId === blockedSell.chainId), false, 'intervening red line must block split BE shift');
    assert.equal(resBlocked.signals.some((s) => s.action === 'UPDATE_TP' && s.chainId === blockedSell.chainId), false, 'original BE 200 must stay untouched');

    // Verify _renderDrawings emits dashed pivot->confirm tail + live "●" dot marker
    let capturedScene = null;
    const origWin = globalThis.window;
    globalThis.window = {
        tvWidget: { activeChart: () => ({}) },
        TVStudyDraw: { syncScene: (_i, _c, scene) => { capturedScene = scene; }, clearInstance: () => {}, registerStudyMeta: () => {}, beginGeneration: () => {} },
    };
    try {
        const dInst = new (headlessPine.compileScript(code, headlessPine.createPineJS()).constructor)();
        const dCtx = headlessPine.createPineContext(splitBars);
        dInst.init(dCtx, getInp);
        for (let i = 0; i < splitBars.length; i++) { dCtx._resetBar(i); dInst.main(dCtx, getInp); dInst.signals(); }
        dInst._renderDrawings({ showLines: true, showStatusCard: false, showOriginal: true, showBreakLabels: false, pastCount: 100, isOverlapping: true, realClose: 150 }, Math.floor(splitBars[splitBars.length - 1].time / 1000), splitBars.length - 1);
    } finally {
        if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
    }
    assert.ok(capturedScene, 'syncScene must be called');
    assert.ok(capturedScene.lines.some((l) => l.style === 'dashed'), 'must draw dashed pivot->confirm tail');
    assert.ok(capturedScene.lines.some((l) => l.style === 'solid'), 'must draw solid live segment after confirmBar');
    assert.ok(capturedScene.labels.some((lb) => lb.text === '●' && /live @/.test(lb.tooltip || '')), 'must draw live confirmation dot (●)');
});
