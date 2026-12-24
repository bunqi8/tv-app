import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TM = require(path.join(ROOT, 'public/features/indicator_strategy/tester_math.js'));
const CM = require(path.join(ROOT, 'public/features/indicator_strategy/chain_math.js'));
const LS_CODE = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/live_session.js'), 'utf8');
const TB_CODE = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');

function createHarness() {
    const synced = [];
    const lsMap = new Map();
    const events = [];
    const replayState = { active: false, cutSec: 0 };
    const engineMap = new Map();
    const execs = [];
    const sb = {
        window: null,
        console,
        setTimeout: (fn) => { fn._t = 1; return fn; },
        clearTimeout: () => {},
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: (ev) => events.push(ev),
        addEventListener: () => {},
        localStorage: { getItem: (k) => lsMap.get(k) || null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: (k) => lsMap.delete(k) },
        TVStrategyTesterMath: TM,
        TVIndicatorStrategyMath: CM,
        TVBarReplay: { isActive: () => replayState.active, getCutoffSec: () => replayState.cutSec },
        StrategyEngine: { resultsByStrategy: engineMap },
        TVTempPaper: {
            getTempAccountId: (n) => `paper_temp_strat_${n.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
            syncSimResult: (name, sim, meta) => synced.push({ name, sim, meta, closed: sim.closedChains.length, open: sim.openChains.length, net: sim.summary.netProfit }),
        },
        TVIndicatorStrategyStore: {
            getConfigSync: () => ({ accountId: 'paper_default', indicatorName: 'LiveTest', enabled: true, ruleMode: 'hook', chainMode: 'sequential', fixedLots: 1 }),
        },
        TVIndicatorStrategyRunner: {
            syncRuntimeFromPaper: () => ({ state: {} }),
            executeIntents: (_aid, _cfg, _sym, px, intents, t) => execs.push({ px, t, intents }),
            getRuntime: () => ({ lastExecKey: '' }),
        },
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:XAUUSD', resolution: () => '5' }) },
    };
    sb.window = sb;
    vm.runInNewContext(LS_CODE, sb);
    vm.runInNewContext(TB_CODE, sb);
    return { sb, LS: sb.TVLiveSession, BR: sb.TVStrategyTesterBridge, synced, events, replayState, engineMap, execs };
}

test('fresh (default) excludes pre-start trades across ledger/chains while include_history counts strictly TV chartSignals', () => {
    const { LS, BR, synced, engineMap } = createHarness();
    const start = Date.UTC(2026, 11, 20, 0, 0);
    const oldEntry = Date.UTC(2026, 11, 18, 10, 0);
    const oldExit = Date.UTC(2026, 11, 18, 12, 0);
    const newEntry = Date.UTC(2026, 11, 21, 10, 0);
    const newExit = Date.UTC(2026, 11, 21, 12, 0);

    BR.setSignalSource('DualPol', 'headless');
    const buf = BR.getBuffer('DualPol') || (BR.recordStudySignal('DualPol', { time: newEntry, open: 100, high: 101, low: 99, close: 100 }, { action: 'BUY', chainId: 'TV_N1', tag: 'sig', price: 100 }, { symbol: 'DERIV:XAUUSD', closed: true }), BR.getBuffer('DualPol'));
    buf.chartSignals = [
        { time: oldEntry, action: 'BUY', chainId: 'TV_O1', tag: 'sig', price: 90, closed: true },
        { time: oldExit, action: 'CLOSE', chainId: 'TV_O1', tag: 'tp', price: 110, closed: true },
        { time: oldEntry, action: 'BUY', chainId: 'TV_RENUM', tag: 'sig', price: 90, closed: true }, // dup with shifted chainId
        { time: newEntry, action: 'BUY', chainId: 'TV_N1', tag: 'sig', price: 100, closed: true },
        { time: newExit, action: 'CLOSE', chainId: 'TV_N1', tag: 'tp', price: 105, closed: true },
        { time: newExit + 60000, action: 'BUY', chainId: 'TV_FORM', tag: 'sig', price: 106, closed: false }, // forming bar ignored
    ];
    buf.headlessSignals = [
        { time: oldEntry - 86400000, action: 'BUY', chainId: 'HL_ONLY', tag: 'hl', price: 50, closed: true },
        { time: oldExit - 86400000, action: 'CLOSE', chainId: 'HL_ONLY', tag: 'hl', price: 250, closed: true },
    ];

    LS.startSession('DualPol', 'live', start, { drawMarker: false, accountId: 'paper_temp_strat_dualpol', symbol: 'DERIV:XAUUSD', res: '5', signalSource: 'tv_chart' });
    assert.equal(LS.getHistoryPolicy('DualPol'), 'fresh');

    const rFresh = LS.syncLiveCatchUp('DualPol');
    assert.deepEqual({ ...rFresh }, { signals: 2, closed: 1, open: 0 });
    assert.equal(synced.at(-1).net, 5);
    assert.equal(engineMap.get('DualPol').closedChains.length, 1);

    // Toggle ON -> includes pre-start TV signal (+20) deduplicated (NO HL_ONLY +200!)
    LS.setHistoryPolicy('DualPol', 'include_history');
    assert.equal(synced.at(-1).closed, 2, 'must include pre-start TV chain');
    assert.equal(synced.at(-1).net, 25, 'must sum TV pre-start (+20) + post-start (+5) with zero dupes and zero HL leakage');
    assert.equal(engineMap.get('DualPol').closedChains.length, 2);

    // Toggle OFF -> cleanly removes pre-start trade back to +5
    LS.setHistoryPolicy('DualPol', 'fresh');
    assert.equal(synced.at(-1).closed, 1);
    assert.equal(synced.at(-1).net, 5);
    assert.equal(engineMap.get('DualPol').closedChains.length, 1);
});

test('notifyStudyBar preserves forward Replay/Live signals on left-scroll prepend and respects Replay cutMs cap', () => {
    const { LS, BR, replayState, synced } = createHarness();
    const cut = Date.UTC(2026, 11, 20, 12, 0);
    const oldStart = Date.UTC(2026, 11, 15, 0, 0);
    const preEntry = Date.UTC(2026, 11, 18, 9, 0);
    const preExit = Date.UTC(2026, 11, 18, 10, 0);
    const fwdEntry = Date.UTC(2026, 11, 20, 10, 0);
    const futEntry = Date.UTC(2026, 11, 22, 10, 0);

    replayState.active = true;
    replayState.cutSec = Math.floor(cut / 1000);
    LS.startSession('RepStrat', 'replay', Date.UTC(2026, 11, 20, 8, 0), { drawMarker: false, accountId: 'paper_temp_strat_rep', symbol: 'DERIV:XAUUSD', res: '5', historyPolicy: 'include_history' });
    BR.setSignalSource('RepStrat', 'tv_chart');
    BR.setRunMode('RepStrat', 'replay');

    // Initial window forward signal before cutMs + future signal after cutMs
    BR.notifyStudyBar('RepStrat', fwdEntry, { symbol: 'DERIV:XAUUSD', resolution: '5' });
    BR.recordStudySignal('RepStrat', { time: fwdEntry, open: 100, high: 102, low: 99, close: 101 }, { action: 'BUY', chainId: 'R_FWD', tag: 'sig', price: 100 }, { symbol: 'DERIV:XAUUSD', closed: true });
    BR.notifyStudyBar('RepStrat', futEntry, { symbol: 'DERIV:XAUUSD', resolution: '5' });
    BR.recordStudySignal('RepStrat', { time: futEntry, open: 120, high: 121, low: 119, close: 120 }, { action: 'BUY', chainId: 'R_FUT', tag: 'sig', price: 120 }, { symbol: 'DERIV:XAUUSD', closed: true });

    // User scrolls left -> TV emits older bar < futEntry: must NOT wipe R_FWD!
    const didReset = BR.notifyStudyBar('RepStrat', oldStart, { symbol: 'DERIV:XAUUSD', resolution: '5' });
    assert.equal(didReset, false, 'left-scroll in active Replay must preserve forward signals');
    const buf = BR.getBuffer('RepStrat');
    assert.equal(buf.earliestChartBarMs, oldStart);
    assert.equal(buf.chartSignals.length, 2);

    BR.recordStudySignal('RepStrat', { time: preEntry, open: 90, high: 91, low: 89, close: 90 }, { action: 'BUY', chainId: 'R_PRE', tag: 'sig', price: 90 }, { symbol: 'DERIV:XAUUSD', closed: true });
    BR.recordStudySignal('RepStrat', { time: preExit, open: 95, high: 96, low: 94, close: 95 }, { action: 'CLOSE', chainId: 'R_PRE', tag: 'tp', price: 95 }, { symbol: 'DERIV:XAUUSD', closed: true });

    assert.ok(buf.chartSignals[0].time < buf.chartSignals[1].time, 'chartSignals stays sorted');
    const catchRes = LS.syncLiveCatchUp('RepStrat');
    assert.deepEqual({ ...catchRes }, { signals: 3, closed: 1, open: 1 }, 'must include R_PRE + R_FWD and strictly exclude R_FUT (> cutMs)');
    assert.equal(synced.at(-1).closed, 1);
    assert.equal(synced.at(-1).open, 1);

    // filterChains caps future chains even when include_history is ON in Replay
    const fc = LS.filterChains('RepStrat', [{ startTime: preEntry }, { startTime: futEntry }], []);
    assert.equal(fc.open.length, 1);
    assert.equal(fc.open[0].startTime, preEntry);

    // True Replay rewind trims signals > cutMs explicitly
    const earlierCut = Date.UTC(2026, 11, 19, 0, 0);
    replayState.cutSec = Math.floor(earlierCut / 1000);
    LS.onReplayCutChanged({ active: true, cutoffSec: replayState.cutSec, isRewind: true });
    assert.equal(buf.chartSignals.every((s) => s.time <= earlierCut), true);
});

test('historyPolicy is isolated per mode (Live <-> Replay) and never leaks across switches', () => {
    const { LS } = createHarness();
    const t0 = Date.UTC(2026, 11, 20, 0, 0);
    LS.startSession('IsoStrat', 'live', t0, { drawMarker: false, accountId: 'paper_temp_strat_iso', historyPolicy: 'include_history' });
    assert.equal(LS.getHistoryPolicy('IsoStrat', 'live'), 'include_history');
    assert.equal(LS.getHistoryPolicy('IsoStrat', 'replay'), 'fresh');

    LS.startSession('IsoStrat', 'replay', t0, { drawMarker: false, accountId: 'paper_temp_strat_iso' });
    assert.equal(LS.getHistoryPolicy('IsoStrat'), 'fresh', 'switching Live -> Replay must default Replay to fresh');
    assert.equal(LS.getHistoryPolicy('IsoStrat', 'live'), 'include_history', 'Live preference preserved independently');

    LS.startSession('IsoStrat', 'live', t0, { drawMarker: false, accountId: 'paper_temp_strat_iso' });
    assert.equal(LS.getHistoryPolicy('IsoStrat'), 'include_history', 'returning to Live restores Live policy');
});

test('saved manual Paper account requires explicit confirmation before include_history import', async () => {
    const { LS, sb, execs } = createHarness();
    const start = Date.UTC(2026, 11, 20, 0, 0);
    const oldT = Date.UTC(2026, 11, 10, 0, 0);
    const newT = Date.UTC(2026, 11, 21, 0, 0);

    LS.startSession('LiveTest', 'live', start, { drawMarker: false, accountId: 'paper_default', symbol: 'XAUUSD', res: '5' });
    // Attempt without confirmation -> rejected safely
    assert.equal(LS.setHistoryPolicy('LiveTest', 'include_history'), null);
    assert.equal(LS.getHistoryPolicy('LiveTest'), 'fresh');

    // Mock confirmModal returning cancel -> stays fresh
    sb.TVStrategyLifecycle = { confirmModal: async () => 'cancel' };
    const rCancel = await LS.requestHistoryPolicy('LiveTest', 'include_history', { accountId: 'paper_default' });
    assert.equal(rCancel.cancelled, true);
    assert.equal(LS.getHistoryPolicy('LiveTest'), 'fresh');

    // Unconfirmed direct session mutation still guard-blocked inside syncLiveCatchUp
    const sess = LS.getSession('LiveTest');
    sess.historyPolicy = 'include_history';
    sess.showPreStart = true;
    const rBlocked = LS.syncLiveCatchUp('LiveTest', [
        { time: oldT, action: 'BUY', chainId: 'O1', tag: 's', price: 100, closed: true },
        { time: newT, action: 'BUY', chainId: 'N1', tag: 's', price: 110, closed: true },
    ]);
    assert.equal(rBlocked.guardBlocked, true);
    assert.equal(execs.length, 1, 'only post-start trade executes while unconfirmed');
    assert.equal(execs[0].t, newT);

    // Explicit confirm authorizes import
    sess.historyPolicy = 'fresh';
    sess.showPreStart = false;
    sb.TVStrategyLifecycle = { confirmModal: async () => 'import' };
    const rOk = await LS.requestHistoryPolicy('LiveTest', 'include_history', { accountId: 'paper_default' });
    assert.equal(rOk.ok, true);
    assert.equal(LS.getHistoryPolicy('LiveTest'), 'include_history');
    assert.equal(LS.getSession('LiveTest').allowSavedHistImport, true);
});
