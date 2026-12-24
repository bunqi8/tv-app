import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PMS = require(path.join(ROOT, 'public/features/paper_mode_scopes.js'));
const Store = require(path.join(ROOT, 'public/features/indicator_strategy/snapshot_store.js'));
const TP = require(path.join(ROOT, 'public/features/indicator_strategy/temp_paper.js'));

function makeMockPaper() {
    const _hotCache = {};
    const _historyMemCache = new Map();
    const _tempLedgerMap = new Map();
    const _statsCache = new Map();
    let hydrated = [];
    const pt = {
        _meta: { accounts: [{ id: 'paper_default', name: 'Paper Simulator', replayPermission: 'all_isolated', initialBalance: 100000 }] },
        _hotCache,
        _historyMemCache,
        _tempLedgerMap,
        _statsCache,
        getTabAccountId: () => 'paper_default',
        getAccountById: (id) => pt._meta.accounts.find((a) => a && a.id === id) || null,
        hydrateScope: (id, sc) => { hydrated.push(`${id}::${sc}`); },
        scheduleOfflineCatchUp: () => {},
        _syncEngineActiveState: () => {},
        notifyListeners: () => {},
        get hydrated() { return hydrated; },
    };
    return pt;
}

test('TVPaperModeScopes defaults manual accounts to both_isolated and unlocks BT contextually', () => {
    assert.equal(PMS.normalizePermission(''), 'both_isolated');
    assert.equal(PMS.normalizePermission('all_isolated'), 'all_isolated');
    assert.equal(PMS.normalizePermission('both_isolated'), 'both_isolated');
    assert.equal(PMS.isMultiLedger('all_isolated'), true);
    assert.equal(PMS.isMultiLedger('both_isolated'), true);
    assert.equal(PMS.isMultiLedger('forward_only'), false);
    // Plain manual Paper account -> Live + Replay only (no redundant empty BT)
    assert.deepEqual(PMS.getAllowedScopesForAccount({ id: 'paper_default', replayPermission: 'both_isolated' }), ['main', 'replay']);
    // Opt-in all_isolated -> all 3
    assert.deepEqual(PMS.getAllowedScopesForAccount({ id: 'paper_default', replayPermission: 'all_isolated' }), ['main', 'replay', 'backtest']);
    // Bound strategy -> automatically unlocks BT
    assert.deepEqual(PMS.getAllowedScopesForAccount({ id: 'paper_default', replayPermission: 'both_isolated' }, false, false, null, { getConfigSync: (id) => id === 'paper_default' ? { indicatorName: 'EMA' } : null }), ['main', 'replay', 'backtest']);
    // Existing backtest open positions OR closed history -> NEVER hides BT
    assert.equal(PMS.hasBacktestLedger({ id: 'paper_default', replayPermission: 'both_isolated' }, { _hotCache: { 'paper_default::backtest': { positions: [{ ticket: 1 }], orders: [] } } }), true);
    assert.equal(PMS.hasBacktestLedger({ id: 'paper_default', replayPermission: 'both_isolated' }, { _historyMemCache: new Map([['paper_default::backtest', [{ id: 1 }]]]) }), true);
    assert.equal(PMS.hasBacktestLedger({ id: 'paper_default', replayPermission: 'both_isolated' }, { _hotCache: {}, _historyMemCache: new Map() }, { getConfigSync: () => null }), false);
    // Strategy accounts always keep all 3 modes
    assert.equal(PMS.hasBacktestLedger({ id: 'paper_temp_strat_x', replayPermission: 'both_isolated' }), true);
    assert.deepEqual(PMS.getAllowedScopesForAccount({ id: 'paper_default', replayPermission: 'forward_only' }), ['main']);

    assert.equal(PMS.setScopeOverride('paper_default', 'backtest'), 'backtest');
    assert.equal(PMS.getScopeOverride('paper_default'), 'backtest');
    assert.equal(PMS.setScopeOverride('paper_default', 'replay'), 'replay');
    assert.equal(PMS.getScopeOverride('paper_default'), 'replay');
    assert.equal(PMS.setScopeOverride('paper_default', 'live'), 'main');
    assert.equal(PMS.getScopeOverride('paper_default'), 'main');
    PMS.clearScopeOverride('paper_default');
    assert.equal(PMS.getScopeOverride('paper_default'), '');

    const pt = makeMockPaper();
    globalThis.PaperTrading = pt;
    globalThis.TVBrokerPanel = { inspectedPaperScope: 'auto', renderOrPatch: () => {}, syncBadgesToDock: () => {} };
    assert.equal(PMS.switchPaperScope('paper_default', 'backtest', { silent: true }), 'backtest');
    assert.equal(globalThis.TVBrokerPanel.inspectedPaperScope, 'backtest');
    assert.ok(pt.hydrated.includes('paper_default::backtest'));
});

test('TVStrategySnapshotStore keys 3 modes × 2 ledgers cleanly and reads legacy ::hl as ::bt::hl', () => {
    const aid = Store.makeCanonicalAccountId('Trendline Touch Retest', { symbol: 'XAUUSD', res: '5', broker: 'FIVEPERCENTONLINE-REAL' });
    assert.equal(Store.normRunMode('backtest'), 'bt');
    assert.equal(Store.normRunMode('live'), 'live');
    assert.equal(Store.normRunMode('replay'), 'replay');
    assert.equal(Store.makeLedgerKey(aid, 'headless', 'backtest'), `${aid}::bt::hl`);
    assert.equal(Store.makeLedgerKey(aid, 'tv_chart', 'backtest'), `${aid}::bt::tv`);
    assert.equal(Store.makeLedgerKey(aid, 'headless', 'live'), `${aid}::live::hl`);
    assert.equal(Store.makeLedgerKey(aid, 'tv_chart', 'replay'), `${aid}::replay::tv`);
    assert.equal(Store.parseModeFromLedgerKey(`${aid}::live::hl`), 'live');
    assert.equal(Store.parseModeFromLedgerKey(`${aid}::replay::tv`), 'replay');
    assert.equal(Store.parseModeFromLedgerKey(`${aid}::hl`), 'backtest');
    assert.equal(Store.parseSourceFromAccountId(`${aid}::live::tv`), 'tv_chart');
    assert.equal(Store.parseSourceFromAccountId(`${aid}::replay::hl`), 'headless');

    const src = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/snapshot_store.js'), 'utf8');
    assert.ok(src.includes("if (mode === 'bt') {\n            const legacyKey = `${aid}::${srcShort(src)}`;"), 'loadSnapshot must fall back to legacy ::hl/::tv strictly for backtest mode');
    assert.ok(src.includes('getAccountModesSummarySync'), 'snapshot_store must expose getAccountModesSummarySync');
});

test('TVTempPaper isolates Backtest, Live, and Replay ledgers inside 1 unified Strategy Account', () => {
    const pt = makeMockPaper();
    globalThis.PaperTrading = pt;
    globalThis.TVStrategySnapshotStore = Store;
    const combo = { symbol: 'XAUUSD', res: '5', broker: 'FIVEPERCENTONLINE-REAL' };
    const aid = TP.getTempAccountId('Trendline Test', combo);

    TP.syncSimResult('Trendline Test', {
        summary: { initialCapital: 100000, endingEquity: 105000 },
        closedChains: [{ chainId: 'bt_1', direction: 'LONG', startTime: 1000, endTime: 2000, avgEntryPrice: 100, totalEntryQty: 1, netPnL: 5000 }],
        openChains: [],
    }, { accountId: aid, combo, symbol: 'XAUUSD', runMode: 'backtest' });

    TP.syncSimResult('Trendline Test', {
        summary: { initialCapital: 100000, endingEquity: 100200 },
        closedChains: [{ chainId: 'lv_1', direction: 'SHORT', startTime: 3000, endTime: 4000, avgEntryPrice: 110, totalEntryQty: 1, netPnL: 200 }],
        openChains: [],
    }, { accountId: aid, combo, symbol: 'XAUUSD', runMode: 'live' });

    // Switching to Live does NOT destroy Backtest
    assert.equal(TP.switchStrategyModeView(aid, 'live'), true);
    assert.equal(pt._hotCache[`${aid}::main`].balance, 100200);
    assert.equal(pt._historyMemCache.get(`${aid}::main`).length, 1);

    // Resetting Live leaves Backtest untouched!
    assert.equal(TP.resetModeScope(aid, 'live'), true);
    assert.equal(TP.hasModeLedgerData(aid, 'live'), false);
    assert.equal(TP.hasModeLedgerData(aid, 'backtest'), true);
    assert.equal(TP.getModeSummary(aid, 'backtest').balance, 105000);

    // Switching back to Backtest instantly restores its $105,000 balance & trade history
    assert.equal(TP.switchStrategyModeView(aid, 'backtest'), true);
    assert.equal(pt._hotCache[`${aid}::main`].balance, 105000);
    assert.equal(pt._historyMemCache.get(`${aid}::main`).length, 1);
    assert.ok(pt._meta.accounts.find((a) => a.id === aid).replayPermission === 'all_isolated');
});

test('paper_accounts defaults to both_isolated with safe _vBothDefaultV2 migration and lazy loading', () => {
    const paSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    const modalSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_account_modal.js'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'public/main.js'), 'utf8');
    assert.ok(paSrc.includes("replayPermission: 'both_isolated'"));
    assert.ok(paSrc.includes('_vBothDefaultV2'));
    assert.ok(paSrc.includes('hasBacktestLedger'));
    assert.ok(modalSrc.includes("id: 'both_isolated'") && modalSrc.includes("id: 'all_isolated'"));
    assert.ok(mainSrc.includes("features/paper_mode_scopes.js?v="), 'paper_mode_scopes.js must load lazily via TVLazyLoadFeature');
    const feHtml = path.resolve(ROOT, '../tv_frontend/public/index.html');
    if (fs.existsSync(feHtml)) {
        assert.ok(!fs.readFileSync(feHtml, 'utf8').includes('paper_mode_scopes.js'), 'zero <head> bytes in index.html');
    }
    const pstSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(pstSrc.includes('!slot.querySelector(`#${PANE_ID}`)'), 'paper_strategy_tabs must re-render #tv-pst-pane after broker_panel full redraw');
});
