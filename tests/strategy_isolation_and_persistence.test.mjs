import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TP_CODE = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/temp_paper.js'), 'utf8');
const LS_CODE = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/live_session.js'), 'utf8');
const PMS_CODE = fs.readFileSync(path.join(ROOT, 'public/features/paper_mode_scopes.js'), 'utf8');

function mkPaperStub() {
    const accounts = [];
    const hotCache = {};
    const hist = new Map();
    const stats = new Map();
    const engMap = new Map();
    return {
        pt: {
            _meta: { accounts },
            _hotCache: hotCache,
            _historyMemCache: hist,
            _statsCache: stats,
            getTabAccountId: () => accounts[0]?.id || '',
            notifyListeners: () => {},
            getSymbolSpec: () => null,
            getAccountById: (id) => accounts.find((a) => a.id === id) || null,
        },
        engMap,
        hotCache,
        hist,
    };
}

test('temp_paper isolates bt::hl, bt::tv, live::tv, replay::tv and separate accounts of the same strategy', () => {
    const { pt, engMap, hotCache, hist } = mkPaperStub();
    const sb = { window: null, console, PaperTrading: pt, StrategyEngine: { resultsByStrategy: engMap } };
    sb.window = sb;
    vm.runInNewContext(TP_CODE, sb);
    const TP = sb.TVTempPaper;

    const a1 = 'paper_temp_strat_tl__deriv_xauusd_5';
    const a2 = 'paper_temp_strat_tl__deriv_xauusd_5_r2';
    const simHl = {
        summary: { initialCapital: 100000, endingEquity: 95488.66 },
        closedChains: [{ chainId: 'H1', direction: 'LONG', startTime: 1000, endTime: 2000, totalEntryQty: 0.01, netPnL: -4511.34, entries: [{ time: 1000, price: 3600 }], exits: [{ time: 2000, price: 3500 }] }],
        openChains: [{ chainId: 'HO1', direction: 'LONG', openQty: 0.01, avgEntryPrice: 3603.865, tp: 3634.695, sl: 3551.86, entries: [{ time: 3000, price: 3603.865 }] }],
        config: { commissionPerLot: 0 },
    };
    const simTv = {
        summary: { initialCapital: 100000, endingEquity: 101200 },
        closedChains: [{ chainId: 'T1', direction: 'SHORT', startTime: 5000, endTime: 6000, totalEntryQty: 0.01, netPnL: 1200, entries: [{ time: 5000, price: 3700 }], exits: [{ time: 6000, price: 3580 }] }],
        openChains: [],
        config: { commissionPerLot: 0 },
    };
    const simLive = {
        summary: { initialCapital: 100000, endingEquity: 100050 },
        closedChains: [{ chainId: 'L1', direction: 'LONG', startTime: 9000, endTime: 9500, totalEntryQty: 0.01, netPnL: 50, entries: [{ time: 9000, price: 3650 }], exits: [{ time: 9500, price: 3655 }] }],
        openChains: [],
        config: { commissionPerLot: 0 },
    };

    // Hydrate Account 1: bt::hl, bt::tv, live::tv
    TP.syncSimResult('TL', simHl, { accountId: a1, runMode: 'backtest', signalSource: 'headless', cachedInfo: { barsCount: 1115715 }, symbol: 'DERIV:XAUUSD' });
    TP.syncSimResult('TL', simTv, { accountId: a1, runMode: 'backtest', signalSource: 'tv_chart', cachedInfo: { barsCount: 500 }, symbol: 'DERIV:XAUUSD' });
    TP.syncSimResult('TL', simLive, { accountId: a1, runMode: 'live', signalSource: 'tv_chart', symbol: 'DERIV:XAUUSD' });

    // Account 1 starts on bt::hl (must NOT be clobbered by bt::tv or live::tv background syncs!)
    assert.equal(hotCache[`${a1}::main`].balance, 95488.66);
    assert.equal(hist.get(`${a1}::main`).length, 1);
    assert.equal(TP.getActiveSim(a1).closedChains[0].chainId, 'H1');
    assert.equal(TP.getActiveCachedInfo(a1).barsCount, 1115715);

    // Switch bt::hl -> bt::tv: exact TV ledger & sim projected
    TP.switchStrategyView(a1, 'backtest', 'tv_chart');
    assert.equal(hotCache[`${a1}::main`].balance, 101200);
    assert.equal(TP.getActiveSim(a1).closedChains[0].chainId, 'T1');
    assert.equal(engMap.get('TL').closedChains[0].chainId, 'T1');

    // Switch bt::tv -> live::tv -> replay::tv (empty!) -> clears StrategyEngine (zero stale leak!)
    TP.switchStrategyView(a1, 'live', 'tv_chart');
    assert.equal(hotCache[`${a1}::main`].balance, 100050);
    TP.switchStrategyView(a1, 'replay', 'tv_chart');
    assert.equal(hotCache[`${a1}::main`].balance, 100000);
    assert.equal(TP.getActiveSim(a1), null);
    assert.equal(engMap.has('TL'), false, 'empty replay ledger must clear StrategyEngine instead of leaking old chains');

    // Switch back to bt::hl: 100% preserved!
    TP.switchStrategyView(a1, 'backtest', 'headless');
    assert.equal(hotCache[`${a1}::main`].balance, 95488.66);
    assert.equal(TP.getActiveSim(a1).closedChains[0].chainId, 'H1');
    assert.equal(TP.getActiveCachedInfo(a1).barsCount, 1115715);

    // Account 2 of same strategy stays completely empty / isolated from Account 1
    TP.ensureTempAccount('TL', { accountId: a2, combo: { symbol: 'XAUUSD', res: '5', broker: 'Deriv' } });
    assert.equal(TP.getActiveSim(a2), null);
    assert.equal(TP.hasLedgerEntry(a2, 'bt', 'hl'), false);
});

test('paper_accounts guards paper_temp_* against live tick TP/SL mutation', () => {
    const paSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    assert.ok(paSrc.includes("if (!acc || String(acc.id || '').startsWith('paper_temp_')) return { dirty: false, pnlDirty: false, fills: 0, closes: 0 };"), '_evaluateScopeTick must skip paper_temp_*');
    assert.ok(paSrc.includes("if (String(acc.id || '').startsWith('paper_temp_')) return;"), 'onPriceTick must return after caching quotes on paper_temp_*');
});

test('live_session isolates sessions per accountId and switchStrategyMode preserves Backtest HL preference', async () => {
    const sb = { window: null, console, setTimeout: () => 0, clearTimeout: () => {}, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } }, dispatchEvent: () => {} };
    sb.window = sb;
    vm.runInNewContext(LS_CODE, sb);
    const LS = sb.TVLiveSession;
    const t0 = Date.UTC(2026, 11, 20, 0, 0);
    LS.startSession('SameStrat', 'live', t0, { drawMarker: false, accountId: 'paper_temp_strat_a1' });
    assert.equal(LS.getSession('SameStrat', 'paper_temp_strat_a1')?.mode, 'live');
    assert.equal(LS.getSession('SameStrat', 'paper_temp_strat_a2'), null, 'Account 2 must NOT inherit Account 1 live session');
    assert.equal(LS.getSession('SameStrat')?.accountId, 'paper_temp_strat_a1', '1-arg lookup remains back-compatible');

    // Verify switchStrategyMode uses skipPersist:true when forcing tv_chart in Live/Replay
    const persistCalls = [];
    const views = [];
    const pmsSb = {
        window: null, console, sessionStorage: undefined,
        TVStrategyTesterBridge: {
            getRunMode: () => 'backtest',
            setRunMode: async () => {},
            getSignalSource: () => 'headless',
            setSignalSource: (_n, s, o) => persistCalls.push({ s, skipPersist: Boolean(o?.skipPersist) }),
            getBuffer: () => null,
        },
        TVTempPaper: {
            getActiveView: () => ({ mode: 'bt', src: 'hl', signalSource: 'headless' }),
            switchStrategyView: (id, m, s) => views.push({ id, m, s }),
            hasLedgerEntry: () => true,
        },
        TVStrategySnapshotStore: { getAccountLedgersSync: () => ({ hl: { signalCount: 10 }, tv: null }) },
        TVLiveSession: LS,
        TVBacktestAutoSync: { unregister: () => {}, register: () => {} },
        TVStrategySnapshotManager: { ensureHydratedFromSnapshot: async () => true },
        TVStrategySnapshotUI: { checkSilentCacheDelta: () => {} },
        FyersAPI: { showToast: () => {} },
    };
    pmsSb.window = pmsSb;
    vm.runInNewContext(PMS_CODE, pmsSb);
    await pmsSb.TVPaperModeScopes.switchStrategyMode('SameStrat', 'paper_temp_strat_a1', 'live', { silent: true });
    assert.deepEqual(JSON.parse(JSON.stringify(persistCalls)), [{ s: 'tv_chart', skipPersist: true }], 'entering Live must NOT overwrite Backtest HL preference in localStorage');
    assert.deepEqual(JSON.parse(JSON.stringify(views)), [{ id: 'paper_temp_strat_a1', m: 'live', s: 'tv_chart' }]);
});
