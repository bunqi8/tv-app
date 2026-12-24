import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadFiles(relPaths, extra = {}) {
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Object, Promise, Intl,
        setTimeout, clearTimeout,
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: () => {},
        addEventListener: () => {},
        ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    for (const rel of relPaths) {
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sb, { filename: rel });
    }
    return sb;
}

const T_2Y = Date.UTC(2024, 11, 24);
const T_1Y = Date.UTC(2025, 11, 24);
const T_6M = Date.UTC(2026, 5, 24);
const T_NOW = Date.UTC(2026, 11, 24);

test('Paper Replay: warmup bars (< startMs) never execute; awaitingReplayCut blocks all; bars inside [startMs..cutMs] execute cleanly', () => {
    let curCutSec = Math.floor(T_6M / 1000);
    const sb = loadFiles(['public/features/indicator_strategy/live_session.js'], {
        TVBarReplay: { isActive: () => true, getCutoffSec: () => curCutSec },
        tvWidget: { activeChart: () => null },
    });
    const LS = sb.TVLiveSession;

    // Awaiting Replay cut: zero executions allowed and startedAtMs stays 0
    const s0 = LS.startSession('Strat R', 'replay', 0, { awaitingReplayCut: true });
    assert.equal(s0.awaitingReplayCut, true);
    assert.equal(s0.startedAtMs, 0);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_1Y), false);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_6M), false);

    // Bar Replay cut lands at T_1Y -> anchors session automatically
    const events = [];
    sb.dispatchEvent = (ev) => events.push(ev.type);
    curCutSec = Math.floor(T_1Y / 1000);
    assert.equal(LS.onReplayCutChanged({ active: true, cutoffSec: curCutSec, isRewind: false }), 1);
    assert.equal(LS.getSession('Strat R').awaitingReplayCut, false);
    assert.equal(LS.getSession('Strat R').startedAtMs, T_1Y);
    assert.ok(events.includes('tv_live_session_changed'));

    // Earlier warmup year (T_2Y..T_1Y-1) blocked; cut candle allowed; future > cut blocked
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_2Y), false);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_1Y - 60000), false);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_1Y), true);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_6M), false);

    // Stepping forward to T_6M allows [T_1Y..T_6M] while still blocking T_2Y
    curCutSec = Math.floor(T_6M / 1000);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_2Y), false);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_1Y + 60000), true);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_6M), true);
    assert.equal(LS.shouldExecuteReplayBar('Strat R', T_NOW), false);
});

test('onReplayCutChanged rewind trims future chartSignals and resets lastExecKey', () => {
    const buf = {
        chartSignals: [{ time: T_1Y, action: 'BUY' }, { time: T_6M, action: 'SELL' }],
    };
    const rt = { lastExecKey: 'old_key' };
    const sb = loadFiles(['public/features/indicator_strategy/live_session.js'], {
        TVBarReplay: { isActive: () => true, getCutoffSec: () => Math.floor(T_1Y / 1000) },
        TVStrategyTesterBridge: { getBuffer: () => buf },
        TVIndicatorStrategyRunner: { getRuntime: () => rt },
        tvWidget: { activeChart: () => null },
    });
    const LS = sb.TVLiveSession;
    LS.startSession('Strat R', 'replay', T_1Y, { accountId: 'paper_temp_r', drawMarker: false });
    LS.onReplayCutChanged({ active: true, cutoffSec: Math.floor(T_1Y / 1000), isRewind: true });
    assert.equal(buf.chartSignals.length, 1);
    assert.equal(buf.chartSignals[0].time, T_1Y);
    assert.equal(rt.lastExecKey, '');
});

test('filterResultForDisplay hides pre-start chains & future rewind chains on chart overlay', () => {
    const sb = loadFiles(['public/features/indicator_strategy/live_session.js'], {
        TVBarReplay: { isActive: () => true, getCutoffSec: () => Math.floor(T_6M / 1000) },
        tvWidget: { activeChart: () => null },
    });
    const LS = sb.TVLiveSession;
    LS.startSession('Strat R', 'replay', T_1Y, { drawMarker: false });
    const sim = {
        openChains: [{ startTime: T_6M }, { startTime: T_NOW }],
        closedChains: [{ startTime: T_2Y }, { startTime: T_1Y + 1000 }],
        executedTrades: [{ time: T_2Y }, { time: T_1Y + 1000 }, { time: T_NOW }],
    };
    const filtered = LS.filterResultForDisplay('Strat R', sim);
    assert.equal(filtered.closedChains.length, 1);
    assert.equal(filtered.closedChains[0].startTime, T_1Y + 1000);
    assert.equal(filtered.openChains.length, 1);
    assert.equal(filtered.openChains[0].startTime, T_6M);
    assert.equal(filtered.executedTrades.length, 1);

    LS.setShowPreStart('Strat R', true);
    assert.equal(LS.filterResultForDisplay('Strat R', sim).closedChains.length, 2);
});

test('syncLiveCatchUp in Replay uses [startedAtMs..cutMs] instead of Date.now()', () => {
    let seenSigs = null;
    const sb = loadFiles(['public/features/indicator_strategy/live_session.js'], {
        TVBarReplay: { isActive: () => true, getCutoffSec: () => Math.floor(T_6M / 1000) },
        TVStrategyTesterMath: {
            simulateSignals: (_n, sigs) => { seenSigs = sigs; return { closedChains: [], openChains: [] }; },
        },
        TVTempPaper: { syncSimResult: () => {}, getTempAccountId: () => 'paper_temp_r' },
        TVStrategyTesterBridge: {
            getBuffer: () => ({
                chartSignals: [
                    { time: T_2Y, action: 'BUY', closed: true },
                    { time: T_1Y, action: 'BUY', closed: true },
                    { time: T_6M, action: 'SELL', closed: true },
                    { time: T_NOW, action: 'BUY', closed: true },
                ],
            }),
            getViewOpts: () => ({}),
            resolveDisplayCurrency: () => 'USD',
        },
        tvWidget: { activeChart: () => null },
    });
    sb.TVLiveSession.startSession('Strat R', 'replay', T_1Y, { signalSource: 'tv_chart', drawMarker: false });
    sb.TVLiveSession.syncLiveCatchUp('Strat R');
    assert.deepEqual(seenSigs.map((s) => s.time), [T_1Y, T_6M]);
});

test('runner.emitSignal blocks pre-cut Replay warmup signals while allowing post-cut signals', () => {
    const orders = [];
    const sb = loadFiles([
        'public/features/indicator_strategy/chain_math.js',
        'public/features/indicator_strategy/live_session.js',
        'public/features/indicator_strategy/runner.js',
    ], {
        TVBarReplay: { isActive: () => true, getCutoffSec: () => Math.floor(T_6M / 1000) },
        TVIndicatorStrategyStore: {
            listAllConfigsSync: () => [{ accountId: 'paper_r', enabled: true, ruleMode: 'hook', runMode: 'replay', indicatorName: 'Strat R', chainMode: 'sequential', fixedLots: 0.01 }],
        },
        PaperTrading: {
            getAccountById: () => ({ id: 'paper_r', name: 'Replay Acc' }),
            getPositions: () => [],
            placeOrder: (p) => { orders.push(p); return { success: true }; },
        },
        tvWidget: { activeChart: () => ({ symbol: () => 'XAUUSD', resolution: () => '5' }) },
    });
    sb.TVLiveSession.startSession('Strat R', 'replay', T_1Y, { drawMarker: false });
    sb.TVIndicatorStrategyRunner.emitSignal('Strat R', { time: T_2Y, close: 2000 }, { action: 'BUY', tag: 'warmup' }, { symbol: 'XAUUSD', closed: true, resolution: '5' });
    assert.equal(orders.length, 0, 'pre-start warmup bar must NOT fire Paper order');
    sb.TVIndicatorStrategyRunner.emitSignal('Strat R', { time: T_1Y, close: 3000 }, { action: 'BUY', tag: 'after' }, { symbol: 'XAUUSD', closed: true, resolution: '5' });
    assert.equal(orders.length, 1, 'bar >= replayStartMs must execute Paper order');
});

test('TVLauncherSelects formats compact ranges and short broker badges cleanly', () => {
    const sb = loadFiles(['public/features/indicator_strategy/launcher_selects.js']);
    const LXS = sb.TVLauncherSelects;
    assert.equal(LXS.fmtRangeCompact(Date.UTC(2001, 0, 1) / 1000, Date.UTC(2026, 11, 1) / 1000), '2001→2026');
    assert.deepEqual({ ...LXS.shortBrokerBadge('FIVEPERCENTONLINE-REAL') }, { label: '5%ers', tone: 'amber' });
    assert.deepEqual({ ...LXS.shortBrokerBadge('DERIV-DEMO') }, { label: 'Deriv', tone: 'violet' });
    assert.deepEqual({ ...LXS.shortBrokerBadge('FYERS') }, { label: 'FYERS', tone: 'blue' });
});
