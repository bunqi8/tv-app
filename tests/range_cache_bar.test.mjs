import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../public/features/indicator_strategy/range_cache_math.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');

const sampleCaches = [
    {
        key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::1',
        broker: 'MT5@FIVEPERCENTONLINE-REAL',
        symbol: 'XAUUSD',
        res: '1',
        barCount: 7144783,
        compressedBytes: 90800000,
        earliestMs: Date.parse('2004-06-11T00:00:00Z'),
        latestMs: Date.parse('2026-12-24T00:00:00Z'),
        internalGaps: [{ from: Date.parse('2020-01-01T00:00:00Z') / 1000, to: Date.parse('2020-01-10T00:00:00Z') / 1000 }],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'MT5@DERIV-DEMO:XAUUSD::1',
        broker: 'MT5@DERIV-DEMO',
        symbol: 'XAUUSD',
        res: '1',
        barCount: 5561149,
        compressedBytes: 73800000,
        earliestMs: Date.parse('2011-01-02T00:00:00Z'),
        latestMs: Date.parse('2026-12-23T00:00:00Z'),
        internalGaps: [],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::5',
        broker: 'MT5@FIVEPERCENTONLINE-REAL',
        symbol: 'XAUUSD',
        res: '5',
        barCount: 17665,
        compressedBytes: 313000,
        earliestMs: Date.parse('2026-09-24T00:00:00Z'),
        latestMs: Date.parse('2026-12-24T00:00:00Z'),
        internalGaps: [],
        ttlInfo: { label: 'Forever' },
    },
    {
        key: 'FYERS:NIFTY50-INDEX::1',
        broker: 'FYERS',
        symbol: 'NIFTY50-INDEX',
        res: '1',
        barCount: 250000,
        compressedBytes: 4200000,
        earliestMs: Date.parse('2023-01-01T00:00:00Z'),
        latestMs: Date.parse('2026-12-23T00:00:00Z'),
        internalGaps: [],
    },
];

test('matchSymbolCaches groups MT5 feeds, prefers higher-coverage 1m over short 5m, isolates FYERS', () => {
    const { feeds, allRows } = M.matchSymbolCaches(sampleCaches, 'DERIV:XAUUSD', '5');
    assert.equal(feeds.length, 2);
    assert.equal(allRows.length, 3);
    assert.ok(feeds.every((f) => f.broker.startsWith('MT5@')));
    const fivePct = feeds.find((f) => f.broker === 'MT5@FIVEPERCENTONLINE-REAL');
    assert.equal(fivePct.effectiveRes, '1');
    assert.equal(fivePct.isDerived, true);
    assert.equal(fivePct.sourceNote, '5 from 1');
    assert.equal(fivePct.gapCount, 1);
    const deriv = M.pickActiveFeed(feeds, 'MT5@DERIV-DEMO');
    assert.equal(deriv.broker, 'MT5@DERIV-DEMO');
    assert.equal(deriv.gapCount, 0);
    assert.equal(deriv.label, 'DERIV Demo');
    assert.ok(deriv.estBarCount > 1000000 && deriv.estBarCount < 1200000);
});

test('computeTimelineModel computes clamped cache, eval, gaps, view bracket, lag, and start pin', () => {
    const cS = Date.parse('2011-01-02T00:00:00Z');
    const cE = Date.parse('2026-12-24T00:00:00Z');
    const eE = Date.parse('2026-12-22T00:00:00Z');
    const vS = Date.parse('2025-12-24T00:00:00Z');
    const tl = M.computeTimelineModel({
        res: '5',
        cacheStartMs: cS, cacheEndMs: cE,
        gaps: [{ fromMs: Date.parse('2020-01-01T00:00:00Z'), toMs: Date.parse('2020-01-10T00:00:00Z') }],
        evalStartMs: cS, evalEndMs: eE,
        viewStartMs: vS, viewEndMs: cE,
        liveStartMs: Date.parse('2026-06-01T00:00:00Z'),
    });
    assert.equal(tl.hasSpan, true);
    assert.equal(tl.cache.leftPct, 0);
    assert.equal(tl.cache.widthPct, 100);
    assert.equal(tl.gapSegments.length, 1);
    assert.equal(tl.hasNewerCache, true);
    assert.ok(tl.behindMs >= 47 * 3600000);
    assert.ok(tl.view.leftPct > 80 && tl.view.widthPct > 0);
    assert.ok(tl.startPinPct > 90 && tl.startPinPct < 100);
});

test('resolveViewWindowMs and tester_math support 5Y preset and Custom dates', () => {
    const aS = Date.parse('2010-01-01T00:00:00Z');
    const aE = Date.parse('2026-12-24T00:00:00Z');
    const w5 = M.resolveViewWindowMs({ rangePreset: '5y', isLiveEnd: true }, aS, aE);
    assert.equal(M.fmtIsoDate(w5.startMs), '2021-12-25');
    assert.equal(w5.endMs, aE);
    const tm5 = TM.resolveDateWindow('5y', '', '', true, [aS, aE], { startMs: aS, endMs: aE });
    assert.equal(tm5.startMs, w5.startMs);
    const wc = M.resolveViewWindowMs({ rangePreset: 'custom', startDate: '2024-03-01', endDate: '2025-06-15', isLiveEnd: false }, aS, aE);
    assert.equal(M.fmtIsoDate(wc.startMs), '2024-03-01');
    assert.equal(M.fmtIsoDate(wc.endMs), '2025-06-15');
});

test('computeWarmupStartSec pads before From date for market sessions', () => {
    const fMs = Date.parse('2025-01-01T00:00:00Z');
    const wSec5 = M.computeWarmupStartSec(fMs, '5', 200);
    assert.ok(wSec5 < fMs / 1000);
    const deltaBars = ((fMs / 1000) - wSec5) / 300;
    assert.ok(deltaBars >= 280 && deltaBars <= 300);
    const wSecD = M.computeWarmupStartSec(fMs, 'D', 200);
    assert.ok(((fMs / 1000) - wSecD) / 86400 >= 280);
});

test('partialRange contract wired across runner, tester_bridge, panel_ui, and index', () => {
    const runner = fs.readFileSync('public/features/indicator_strategy/runner.js', 'utf8');
    const bridge = fs.readFileSync('public/features/indicator_strategy/tester_bridge.js', 'utf8');
    const panel = fs.readFileSync('public/features/indicator_strategy/strategy_panel_ui.js', 'utf8');
    const idx = fs.readFileSync('public/features/indicator_strategy/index.js', 'utf8');
    assert.ok(runner.includes('effAllCached'));
    assert.ok(bridge.includes('!opts.partialRange'));
    assert.ok(bridge.includes('startSec: opts.startSec'));
    assert.ok(panel.includes('tv-rcb-mount'));
    assert.ok(idx.includes('range_cache_math.js') && idx.includes('range_cache_bar.js'));
    const rcb = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    assert.ok(rcb.includes('bm?.symbol || tInfo.stratSym || buf?.targetSym'));
    assert.ok(rcb.includes('isChartMismatch'));
});

test('markActiveSource highlights exactly one row across multiple brokers', () => {
    const { feeds, allRows } = M.matchSymbolCaches(sampleCaches, 'DERIV:XAUUSD', '5');
    const active = M.pickActiveFeed(feeds, 'MT5@DERIV-DEMO');
    const marked = M.markActiveSource(allRows, active);
    const activeRows = marked.filter((r) => r.isActiveSource);
    assert.equal(activeRows.length, 1);
    assert.equal(activeRows[0].broker, 'MT5@DERIV-DEMO');
    assert.equal(activeRows[0].res, '1');
});

test('findMt5AccountIdForBroker strictly matches server and prefers connected account', () => {
    const accs = [
        { id: 'acc-5ers', server: 'FivePercentOnline-Real', connected: true },
        { id: 'acc-deriv-old', server: 'Deriv-Demo', connected: false },
        { id: 'acc-deriv-live', server: 'Deriv-Demo', connected: true },
    ];
    assert.equal(M.findMt5AccountIdForBroker(accs, 'MT5@DERIV-DEMO'), 'acc-deriv-live');
    assert.equal(M.findMt5AccountIdForBroker(accs, 'MT5@FIVEPERCENTONLINE-REAL'), 'acc-5ers');
    assert.equal(M.findMt5AccountIdForBroker(accs, 'MT5@EXNESS-REAL'), null);
    assert.equal(M.findMt5AccountIdForBroker(accs, 'FYERS'), null);
});

test('snapshot_sync normalizes unused Auto TP/SL ratios while preserving real Manual/fee diffs', () => {
    const SS = require('../public/features/indicator_strategy/snapshot_sync.js');
    const saved = { fullHash: 'old', codeHash: 'c1', inputsHash: 'i1', tpSig: 'auto:4|auto:1|cf:011111', chainSig: 'C:20', feeSig: 'f1', specSig: 's1', barSrcSig: 'b1' };
    const curAuto = SS.buildFingerprint({ code: '', tpPolicy: { tpMode: 'auto', tpRr: 1, slMode: 'auto', slRr: 2, coverFeesInTp: false } });
    assert.equal(curAuto.tpSig, 'auto:0|auto:0|cf:011111');
    assert.equal(SS.diffFingerprints(saved, { ...saved, fullHash: 'new', tpSig: curAuto.tpSig }).changed, false);
    assert.equal(SS.diffFingerprints(saved, { ...saved, fullHash: 'new', tpSig: 'manual:2|auto:0|cf:011111' }).changed, true);
    assert.equal(SS.diffFingerprints(saved, { ...saved, fullHash: 'new', tpSig: 'auto:0|auto:0|cf:111111' }).changed, true);
});

test('cache_autosync and cache_manager strictly isolate MT5@server and never leak into FYERS', () => {
    const CA = require('../public/features/indicator_strategy/cache_autosync.js');
    const hit = CA.matchCacheMeta({ baseSym: 'XAUUSD', res: '1', broker: 'MT5@DERIV-DEMO' }, sampleCaches);
    assert.equal(hit.broker, 'MT5@DERIV-DEMO');
    const miss = CA.matchCacheMeta({ baseSym: 'XAUUSD', res: '1', broker: 'MT5@FTMO-DEMO' }, sampleCaches);
    assert.equal(miss, null);
    const cm = fs.readFileSync('public/features/cache_manager/ui.js', 'utf8');
    assert.ok(!cm.includes("=== 'MT5' && global.MT5API?.fetchBars"));
    assert.ok(cm.includes("startsWith('MT5')"));
    const php = fs.readFileSync('public/features/paper_history_prefetch.js', 'utf8');
    assert.ok(php.includes('findMt5AccountForBroker'));
    const rca = fs.readFileSync('public/features/indicator_strategy/range_cache_actions.js', 'utf8');
    assert.ok(rca.includes('tvrcb-dl-go') && rca.includes('tvrcb-dl-tail') && rca.includes('data-rcb-redl') && rca.includes('data-rcb-del'));
});

test('matchSymbolCaches returns empty on blank symbol and strategy_settings uses getTabAccountId', () => {
    const empty = M.matchSymbolCaches(sampleCaches, '', '5');
    assert.equal(empty.feeds.length, 0);
    assert.equal(empty.allRows.length, 0);
    const ss = fs.readFileSync('public/features/indicator_strategy/strategy_settings.js', 'utf8');
    assert.ok(ss.includes('getTabAccountId'));
    const rcb = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    assert.ok(rcb.includes('getTabAccountId'));
});

test('verifyOverlapAndMerge skips cold warmup prefix via verifyStartMs and fetchDeltaBars strips MT5 prefix', async () => {
    const SS = require('../public/features/indicator_strategy/snapshot_sync.js');
    const t0 = Date.parse('2026-09-24T13:10:00Z');
    const warmEnd = t0 + 4 * 3600000;
    const saved = [
        { time: t0 + 3600000, action: 'BUY', price: 3500, chainId: 'C_cold' },
        { time: warmEnd + 300000, action: 'SELL', price: 3510, chainId: 'C_warm' },
    ];
    const delta = [
        { time: warmEnd + 300000, action: 'SELL', price: 3510, chainId: 'C_warm' },
        { time: warmEnd + 86400000, action: 'BUY', price: 3520, chainId: 'C_new' },
    ];
    const okRes = SS.verifyOverlapAndMerge({ savedSignals: saved, deltaSignals: delta, overlapStartMs: t0, verifyStartMs: warmEnd, cutoffMs: warmEnd + 3600000 });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.matchedOverlap, 1);
    assert.equal(okRes.addedCount, 1);
    const badRes = SS.verifyOverlapAndMerge({ savedSignals: saved, deltaSignals: delta.slice(1), overlapStartMs: t0, verifyStartMs: warmEnd, cutoffMs: warmEnd + 3600000 });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.mismatchCount, 1);
    const prevBc = globalThis.TVBarCache;
    let seenSym = '';
    globalThis.TVBarCache = { readBars: async (_b, s) => { seenSym = s; return { bars: [{ time: t0 + 3900000, open: 1, high: 1, low: 1, close: 1 }], covered: false }; } };
    try {
        const hit = await SS.fetchDeltaBars({ symbol: 'DERIV:XAUUSD', res: '5', sourceRes: '5m from 1m', broker: 'MT5@DERIV-DEMO', fromSec: Math.floor(t0 / 1000), toSec: Math.floor(t0 / 1000) + 4200 });
        assert.equal(seenSym, 'XAUUSD');
        assert.equal(hit.ok, true);
        assert.equal(hit.source, 'cache(1→5)');
    } finally {
        globalThis.TVBarCache = prevBc;
    }
});

test('range_cache_actions defaults depth to MAX and remembers user overrides per account', () => {
    const RCA = require('../public/features/indicator_strategy/range_cache_actions.js');
    assert.equal(RCA.DEFAULT_DEPTH, 7300);
    const def = RCA.getPrefs('paper_temp_test_a');
    assert.equal(def.dlDepth, 7300);
    assert.equal(def.dlTf, '1');
    assert.equal(def.showOtherServers, false);
    RCA.savePrefs('paper_temp_test_a', { dlDepth: 1825, dlTf: '1,D', rangePreset: '1y', showOtherServers: true }, true);
    const savedA = RCA.getPrefs('paper_temp_test_a');
    assert.equal(savedA.dlDepth, 1825);
    assert.equal(savedA.dlTf, '1,D');
    assert.equal(savedA.rangePreset, '1y');
    assert.equal(savedA.showOtherServers, true);
    const savedB = RCA.getPrefs('paper_temp_test_b');
    assert.equal(savedB.dlDepth, 1825);
    assert.equal(savedB.rangePreset, '');
    const rcb = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    assert.ok(rcb.includes('isBoundAccount') && rcb.includes('Manage Cache'));
    const rcaSrc = fs.readFileSync('public/features/indicator_strategy/range_cache_actions.js', 'utf8');
    assert.ok(rcaSrc.includes('data-rcb-new-srv') && !rcaSrc.includes('data-rcb-use-brk'));
});

test('paper_mode_scopes remembers BT::TV and BT::HL across Live, Replay, Backtest, and reload restore', async () => {
    const PMS = require('../public/features/paper_mode_scopes.js');
    let curMode = 'backtest';
    let curSrc = 'headless';
    const switched = [];
    globalThis.TVStrategyTesterBridge = {
        getRunMode: () => curMode,
        setRunMode: async (_s, m) => { curMode = m; },
        getSignalSource: () => curSrc,
        setSignalSource: (_s, src) => { curSrc = src; },
        getBuffer: () => null,
    };
    globalThis.TVTempPaper = {
        getActiveView: () => ({ signalSource: curSrc }),
        switchStrategyView: (_id, m, s) => { switched.push(`${m}:${s}`); },
        hasLedgerEntry: () => true,
    };
    const aid = 'paper_temp_strat_demo_deriv_xauusd_5';
    await PMS.switchStrategyLedger('Demo', aid, 'tv_chart');
    assert.equal(curSrc, 'tv_chart');
    await PMS.switchStrategyMode('Demo', aid, 'live', { silent: true });
    assert.equal(curMode, 'live');
    assert.equal(curSrc, 'tv_chart');
    await PMS.switchStrategyMode('Demo', aid, 'replay', { silent: true });
    assert.equal(curMode, 'replay');
    await PMS.switchStrategyMode('Demo', aid, 'backtest', { silent: true });
    assert.equal(curMode, 'backtest');
    assert.equal(curSrc, 'tv_chart');
    // Simulate reload resetting runtime variables to defaults
    curMode = 'backtest';
    curSrc = 'headless';
    const restored = await PMS.restoreSavedStratView('Demo', aid);
    assert.deepEqual(restored, { mode: 'backtest', btSource: 'tv_chart' });
    assert.equal(curSrc, 'tv_chart');
    assert.ok(switched.includes('live:tv_chart') && switched.includes('replay:tv_chart'));
    delete globalThis.TVStrategyTesterBridge;
    delete globalThis.TVTempPaper;
});
