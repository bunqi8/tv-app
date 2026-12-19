import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = require(path.join(ROOT, 'public/features/indicator_strategy/chain_math.js'));
const Store = require(path.join(ROOT, 'public/features/indicator_strategy/store.js'));
const Runner = require(path.join(ROOT, 'public/features/indicator_strategy/runner.js'));

test('IndicatorStrategyMath evaluates rules, hashes deterministically, and sizes risk cleanly', () => {
    const c1 = M.normalizeConfig({ indicatorName: 'SuperTrend', ruleMode: 'plot_rule', fixedLots: 0.05 });
    const c2 = M.normalizeConfig({ indicatorName: 'SuperTrend', ruleMode: 'plot_rule', fixedLots: 0.05 });
    const c3 = M.normalizeConfig({ indicatorName: 'SuperTrend', ruleMode: 'plot_rule', fixedLots: 0.1 });
    assert.equal(M.computeRuleHash(c1), M.computeRuleHash(c2));
    assert.notEqual(M.computeRuleHash(c1), M.computeRuleHash(c3));

    assert.equal(M.evaluateRuleCondition({ enabled: true, op: 'cross_over', left: 'close', right: 'plot_0' }, { close: 105 }, { close: 99 }, { plot_0: 102 }, { plot_0: 100 }), true);
    assert.equal(M.evaluateRuleCondition({ enabled: true, op: 'cross_over', left: 'close', right: 'plot_0' }, { close: 105 }, { close: 103 }, { plot_0: 102 }, { plot_0: 100 }), false);
    assert.equal(M.evaluateRuleCondition({ enabled: true, op: 'cross_under', left: 'plot_0', right: 'plot_1' }, { close: 100 }, { close: 100 }, { plot_0: 9, plot_1: 10 }, { plot_0: 11, plot_1: 10 }), true);
    assert.equal(M.evaluateRuleCondition({ enabled: true, op: 'state_flip_up', left: 'plot_0' }, {}, {}, { plot_0: 1 }, { plot_0: -1 }), true);
    assert.equal(M.evaluateRuleCondition({ enabled: true, op: 'state_flip_down', left: 'plot_0' }, {}, {}, { plot_0: -1 }, { plot_0: 1 }), true);

    const slTp = M.computeSlTp({ slMode: 'pct', slValue: 1, tpMode: 'pct', tpValue: 2 }, 'BUY', 100);
    assert.equal(slTp.sl, 99);
    assert.equal(slTp.tp, 102);

    assert.equal(M.computeOrderLots({ sizingMode: 'fixed_lots', fixedLots: 0.25 }, 10000, 100, 99), 0.25);
    assert.equal(M.computeOrderLots({ sizingMode: 'risk_pct', riskPct: 1, fixedLots: 0.01 }, 10000, 100, 95), 20);
    assert.equal(M.computeOrderLots({ sizingMode: 'equity_pct', equityPct: 10, fixedLots: 0.01 }, 10000, 100, 0), 10);
});

test('IndicatorStrategyMath enforces Sequential / Pyramid / Concurrent chain modes and groups history', () => {
    const seq = M.normalizeConfig({ chainMode: 'sequential', reverseOnOpposite: true });
    const st = { activeChainId: '', nextChainSeq: 1, openLegs: 0, openSide: '' };
    const open1 = M.applyChainPolicy(seq, { action: 'BUY' }, st);
    assert.equal(open1.length, 1);
    assert.equal(open1[0].chainId, 'C1');

    // Blocked in sequential while BUY is open
    assert.equal(M.applyChainPolicy(seq, { action: 'BUY' }, { activeChainId: 'C1', nextChainSeq: 2, openLegs: 1, openSide: 'BUY' }).length, 0);

    // Opposite reverses cleanly
    const rev = M.applyChainPolicy(seq, { action: 'SELL' }, { activeChainId: 'C1', nextChainSeq: 2, openLegs: 1, openSide: 'BUY' });
    assert.equal(rev.length, 2);
    assert.equal(rev[0].action, 'CLOSE');
    assert.equal(rev[1].action, 'SELL');

    // Pyramid respects maxLegs
    const pyr = M.normalizeConfig({ chainMode: 'pyramid', maxLegs: 2 });
    assert.equal(M.applyChainPolicy(pyr, { action: 'BUY' }, { activeChainId: 'C1', nextChainSeq: 2, openLegs: 1, openSide: 'BUY' })[0].chainId, 'C1');
    assert.equal(M.applyChainPolicy(pyr, { action: 'BUY' }, { activeChainId: 'C1', nextChainSeq: 2, openLegs: 2, openSide: 'BUY' }).length, 0);

    // Comment roundtrip & chain grouping
    const cmt = M.formatChainComment('C7', 'entry', 'deadbeef');
    assert.deepEqual(M.parseChainComment(cmt), { chainId: 'C7', ruleHash: 'deadbeef', tag: 'entry' });
    const chains = M.groupHistoryByChain([
        { comment: cmt, lots: 0.1, profit: 50, type: 'BUY', symbol: 'BTCUSD', open_ts: 1000, close_ts: 2000 },
        { comment: cmt, lots: 0.2, profit: -10, type: 'BUY', symbol: 'BTCUSD', open_ts: 1200, close_ts: 2500 },
        { comment: 'Manual trade', lots: 1, profit: 999, type: 'SELL', symbol: 'BTCUSD', open_ts: 3000, close_ts: 4000 },
    ], [{ comment: cmt, lots: 0.05, profit: 5, type: 'BUY', symbol: 'BTCUSD', ts: 2600 }]);
    assert.equal(chains.length, 1);
    assert.equal(chains[0].chainId, 'C7');
    assert.equal(chains[0].legs, 3);
    assert.equal(chains[0].openLegs, 1);
    assert.equal(chains[0].totalLots, 0.35);
    assert.equal(chains[0].netPnL, 45);
});

test('RepaintTracker detects modified closed-bar signals and runBacktestOnBars computes trade metrics', () => {
    const rt = new M.RepaintTracker();
    assert.equal(rt.recordClosedBar(1000, 'BUY:st'), false);
    assert.equal(rt.recordClosedBar(1000, 'BUY:st'), false);
    assert.equal(rt.recordClosedBar(1000, 'NONE'), true);
    assert.equal(rt.repaintCount, 1);

    const bars = [];
    for (let i = 0; i < 60; i++) {
        const px = i < 20 ? 100 - i * 0.2 : (i < 40 ? 96 + (i - 20) * 1.2 : 120 - (i - 40) * 0.8);
        bars.push({ time: 1700000000000 + i * 60000, open: px, high: px + 1, low: px - 1, close: px, volume: 100 });
    }
    const cfg = M.normalizeConfig({
        enabled: true,
        ruleMode: 'plot_rule',
        execTiming: 'bar_close',
        chainMode: 'sequential',
        reverseOnOpposite: true,
        sizingMode: 'fixed_lots',
        fixedLots: 1,
        warmupBars: 5,
        buyRule: { enabled: true, op: 'cross_over', left: 'close', right: 'plot_0', value: 0 },
        sellRule: { enabled: true, op: 'cross_under', left: 'close', right: 'plot_0', value: 0 },
    });
    const res = M.runBacktestOnBars(cfg, bars, (_bar, i) => ({ plot_0: i < 22 ? 101 : (i < 42 ? 105 : 112) }), { initialBalance: 10000, commissionPerLot: 0.5 });
    assert.ok(res.totalTrades >= 1);
    assert.equal(res.totalTrades, res.winCount + res.lossCount);
    assert.ok(Number.isFinite(res.netPnL));
    assert.ok(res.maxDrawdownPct >= 0);
});

test('IndicatorStrategyRunner blocks stale historical bars from firing live Paper orders', async () => {
    const placed = [];
    globalThis.TVIndicatorStrategyMath = M;
    globalThis.TVIndicatorStrategyStore = Store;
    globalThis.PaperTrading = {
        getAccountById: (id) => ({ id, name: 'Test', balance: 10000, initialBalance: 10000 }),
        getPositions: () => [],
        placeOrder: (p) => { placed.push(p); return { success: true, ticket: 1 }; },
        closePosition: () => ({ success: true }),
    };
    await Store.saveConfig('paper_test_1', { enabled: true, indicatorName: 'SuperTrend Custom', ruleMode: 'hook', warmupBars: 0, fixedLots: 0.02 });

    // Historical bar (>5m ago) without Replay must be ignored
    const histCount = Runner.emitSignal('SuperTrend Custom', { time: Date.now() - 3600000, close: 100 }, { action: 'BUY' }, { symbol: 'BTCUSD' });
    assert.equal(histCount, 0);
    assert.equal(placed.length, 0);

    // Live bar emits cleanly with [STRAT:C1@...] tag
    const liveCount = Runner.emitSignal('SuperTrend Custom', { time: Date.now(), close: 100 }, { action: 'BUY' }, { symbol: 'BTCUSD' });
    assert.equal(liveCount, 1);
    assert.equal(placed.length, 1);
    assert.match(placed[0].comment, /^\[STRAT:C1@[0-9a-f]{8}\]/);
    assert.equal(placed[0].lots, 0.02);

    await Store.deleteConfig('paper_test_1');
});
