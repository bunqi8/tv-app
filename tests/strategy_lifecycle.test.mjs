import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeStorage() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(String(k), String(v)); },
        removeItem: (k) => { m.delete(String(k)); },
        _m: m,
    };
}

function loadFiles(relPaths, extra = {}) {
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Object, Promise,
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

test('lifecycle.isSavedStrategyAccount distinguishes paper_default, saved accounts, and temp accounts', () => {
    const sb = loadFiles(['public/features/indicator_strategy/lifecycle.js']);
    const L = sb.TVStrategyLifecycle;
    const store = {
        getConfigSync: (id) => (id === 'paper_default' ? { indicatorName: 'MyStrat', enabled: true } : null),
    };
    const paper = {
        _meta: {
            accounts: [
                { id: 'paper_default', ephemeral: false },
                { id: 'paper_saved_1', ephemeral: false },
                { id: 'paper_temp_x', ephemeral: true },
            ],
        },
    };
    assert.equal(L.isSavedStrategyAccount('paper_default', store, paper), true);
    assert.equal(L.isSavedStrategyAccount('paper_saved_1', store, paper), true);
    assert.equal(L.isSavedStrategyAccount('paper_temp_x', store, paper), false);
    assert.equal(L.isSavedStrategyAccount('__sandbox__', store, paper), false);
    assert.equal(L.isSavedStrategyAccount('', store, paper), false);
});

test('handleLegendDelete syncs plotEnabled=false so plot_controller never re-plots behind user', () => {
    const events = [];
    const patches = [];
    const studies = []; // study already gone from chart
    const ls = makeStorage();
    const ss = makeStorage();
    const sb = loadFiles([
        'public/features/indicator_strategy/plot_controller.js',
        'public/features/indicator_strategy/lifecycle.js',
    ], {
        localStorage: ls,
        sessionStorage: ss,
        _tvGetBarsInFlight: 0,
        dispatchEvent: (ev) => events.push({ type: ev.type, detail: ev.detail }),
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:XAUUSD', resolution: () => '5', getAllStudies: () => studies }) },
        TVStratTabSession: { patchTabStrategy: (p) => patches.push(p) },
        TVStrategyTesterBridge: { getBuffer: () => ({ plotHidden: false }) },
        FyersAPI: { showToast: () => {} },
    });
    sb.TVStrategyPlotController.register({
        accountId: 'paper_temp_1', strategyName: 'Alpha Strat', symbol: 'XAUUSD', res: '5', broker: 'mt5', server: 'Deriv-Demo', plotEnabled: true,
    });
    assert.equal(sb.TVStrategyPlotController.getEntry('paper_temp_1').plotEnabled, true);

    sb.TVStrategyLifecycle.handleLegendDelete('Alpha Strat', { immediate: true });
    assert.equal(sb.TVStrategyPlotController.getEntry('paper_temp_1').plotEnabled, false);
    assert.equal(patches[patches.length - 1].plotEnabled, false);
    assert.equal(events[events.length - 1].detail.reason, 'legend_delete');

    // False-positive guard: if study is still on chart, do nothing
    sb.TVStrategyPlotController.setPlotEnabled('paper_temp_1', true);
    studies.push({ id: 's1', name: 'Alpha Strat' });
    sb.TVStrategyLifecycle.handleLegendDelete('Alpha Strat', { immediate: true });
    assert.equal(sb.TVStrategyPlotController.getEntry('paper_temp_1').plotEnabled, true);
});

test('detachSavedAccountStrategy pauses or detaches cleanly without wiping history and respects shared studies', async () => {
    const saved = [];
    const removed = [];
    const cleared = [];
    const unsync = [];
    const studies = [{ id: 's1', name: 'Shared Strat' }];
    const sb = loadFiles([
        'public/features/indicator_strategy/plot_controller.js',
        'public/features/indicator_strategy/lifecycle.js',
    ], {
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        tvWidget: {
            saveChartToServer: () => Promise.resolve(),
            activeChart: () => ({
                symbol: () => 'XAUUSD', resolution: () => '5',
                getAllStudies: () => studies.slice(),
                removeEntity: (id) => { removed.push(id); },
            }),
        },
        TVIndicatorStrategyStore: {
            getConfigSync: (id) => ({ accountId: id, indicatorName: 'Shared Strat', enabled: true, autoPlot: true }),
            saveConfig: async (id, cfg) => { saved.push({ id, cfg }); },
            listAllConfigsSync: () => [{ accountId: 'paper_keep', indicatorName: 'Shared Strat', enabled: true }],
        },
        TVStratTabSession: {
            removeAllMatchingStudies: (n) => { removed.push(`all:${n}`); return 1; },
            removeTabStrategy: () => {},
            forceSaveChartLayout: () => {},
        },
        TVLiveSession: { clearSession: (n) => cleared.push(n) },
        TVBacktestAutoSync: { unregister: (n) => unsync.push(n) },
        TVStrategyTesterBridge: { closeStrategy: () => {} },
        TVBrokerPanel: { renderOrPatch: () => {} },
        TVPaperStrategyTabs: { injectSubTabs: () => {} },
        FyersAPI: { showToast: () => {} },
    });
    sb.TVStrategyPlotController.register({ accountId: 'paper_1', strategyName: 'Shared Strat', symbol: 'XAUUSD', res: '5', plotEnabled: true });
    sb.TVStrategyPlotController.register({ accountId: 'paper_keep', strategyName: 'Shared Strat', symbol: 'XAUUSD', res: '5', plotEnabled: true });

    // Sibling still plotted -> must NOT remove chart study or stop live session!
    await sb.TVStrategyLifecycle.detachSavedAccountStrategy('paper_1', 'Shared Strat', { pauseOnly: false, silent: true });
    assert.equal(saved[0].cfg.enabled, false);
    assert.equal(saved[0].cfg.indicatorName, '');
    assert.equal(removed.length, 0, 'must keep chart study while paper_keep still uses it');
    assert.equal(cleared.length, 0);

    // Pause mode keeps indicatorName binding while flipping enabled=false
    await sb.TVStrategyLifecycle.detachSavedAccountStrategy('paper_keep', 'Shared Strat', { pauseOnly: true, silent: true });
    assert.equal(saved[1].cfg.enabled, false);
    assert.equal(saved[1].cfg.indicatorName, 'Shared Strat');
    assert.ok(removed.includes('all:Shared Strat'));
});

test('cleanupDeletedScript removes temp accounts, chart studies, live/autosync, and detaches saved configs', () => {
    const savedCfgs = [];
    const deletedCfgs = [];
    const ls = makeStorage();
    ls.setItem('tv_active_strategy', 'Doomed Strat');
    const sb = loadFiles([
        'public/features/indicator_strategy/temp_paper.js',
        'public/features/indicator_strategy/plot_controller.js',
        'public/features/indicator_strategy/lifecycle.js',
    ], {
        localStorage: ls,
        sessionStorage: makeStorage(),
        PaperTrading: {
            _meta: {
                accounts: [
                    { id: 'paper_default', ephemeral: false },
                    { id: 'paper_temp_doomed_strat', strategyName: 'Doomed Strat', ephemeral: true },
                    { id: 'paper_saved_1', ephemeral: false },
                ],
            },
            _hotCache: {}, _historyMemCache: new Map(), _tempLedgerMap: new Map(), _statsCache: new Map(),
            getTabAccountId: () => 'paper_default', selectTabAccount: () => {}, notifyListeners: () => {},
        },
        TVIndicatorStrategyStore: {
            listAllConfigsSync: () => [
                { accountId: 'paper_saved_1', indicatorName: 'Doomed Strat', enabled: true },
                { accountId: 'paper_temp_doomed_strat', indicatorName: 'Doomed Strat', enabled: true },
            ],
            saveConfig: (id, cfg) => savedCfgs.push({ id, cfg }),
            deleteConfig: (id) => deletedCfgs.push(id),
        },
        TVStratTabSession: { removeAllMatchingStudies: () => 1, removeTabStrategy: () => {}, forceSaveChartLayout: () => {} },
        TVLiveSession: { clearSession: () => {} },
        TVBacktestAutoSync: { unregister: () => {} },
        TVStrategyTesterBridge: { closeStrategy: () => {} },
        TVBrokerPanel: { renderOrPatch: () => {} },
        TVPaperStrategyTabs: { injectSubTabs: () => {} },
    });
    sb.TVStrategyPlotController.register({ accountId: 'paper_temp_doomed_strat', strategyName: 'Doomed Strat', symbol: 'XAUUSD', res: '5', plotEnabled: true });
    const out = sb.TVStrategyLifecycle.cleanupDeletedScript('Doomed Strat');
    assert.ok(out.removedStudies >= 1);
    assert.ok(out.removedAccounts >= 1);
    assert.equal(sb.PaperTrading._meta.accounts.length, 2);
    assert.equal(sb.TVStrategyPlotController.getEntry('paper_temp_doomed_strat'), null);
    assert.deepEqual(deletedCfgs, ['paper_temp_doomed_strat']);
    assert.equal(savedCfgs[0].id, 'paper_saved_1');
    assert.equal(savedCfgs[0].cfg.enabled, false);
    assert.equal(savedCfgs[0].cfg.indicatorName, '');
    assert.equal(ls.getItem('tv_active_strategy'), null);
});

test('cleanupDeletedAccount disables archived strategy config, unregisters plot, and preserves history', () => {
    const saved = [];
    const removedStudies = [];
    const unsync = [];
    const sb = loadFiles([
        'public/features/indicator_strategy/plot_controller.js',
        'public/features/indicator_strategy/lifecycle.js',
    ], {
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        TVIndicatorStrategyStore: {
            getConfigSync: () => ({ accountId: 'paper_arch_1', indicatorName: 'Old Strat', enabled: true, autoPlot: true }),
            saveConfig: (id, cfg) => saved.push({ id, cfg }),
            listAllConfigsSync: () => [],
        },
        TVStratTabSession: {
            removeAllMatchingStudies: (n) => { removedStudies.push(n); return 1; },
            removeTabStrategy: () => {},
            forceSaveChartLayout: () => {},
        },
        TVBacktestAutoSync: { unregister: (n) => unsync.push(n) },
        TVLiveSession: { getSession: () => ({ accountId: 'paper_arch_1' }), clearSession: () => {} },
        TVStrategyTesterBridge: { closeStrategy: () => {} },
    });
    sb.TVStrategyPlotController.register({ accountId: 'paper_arch_1', strategyName: 'Old Strat', symbol: 'XAUUSD', res: '5', plotEnabled: true });
    sb.TVStrategyLifecycle.cleanupDeletedAccount('paper_arch_1');
    assert.equal(sb.TVStrategyPlotController.getEntry('paper_arch_1'), null);
    assert.deepEqual(removedStudies, ['Old Strat']);
    assert.deepEqual(unsync, ['Old Strat']);
    assert.equal(saved[0].cfg.enabled, false);
    assert.equal(saved[0].cfg.indicatorName, 'Old Strat', 'keep name for archive restore');
});

test('tab_session supports multiple concurrent strategies per tab and legacy single-object migration', async () => {
    const ss = makeStorage();
    const ls = makeStorage();
    // Seed legacy single-object format
    ss.setItem('tv_active_tab_strategy_v1', JSON.stringify({
        strategyName: 'Strat A', accountId: 'paper_temp_a', symbol: 'XAUUSD', res: '5', runMode: 'backtest',
    }));
    const restoredNames = [];
    const sb = loadFiles(['public/features/indicator_strategy/tab_session.js'], {
        sessionStorage: ss,
        localStorage: ls,
        TVStrategyTesterBridge: {
            getViewOpts: () => ({}), setSignalSource: () => {}, setRunMode: async () => {},
            resolveDisplayCurrency: () => 'USD',
            openStandaloneTest: async (n) => { restoredNames.push(n); },
        },
        TVStrategyPlotController: { register: () => {} },
        TVTempPaper: { ensureTempAccount: (_n, o) => ({ id: o.accountId || 'paper_temp_new' }) },
        PaperTrading: { selectTabAccount: () => {} },
        TVBrokerPanel: { inspectedPaperAccountId: '' },
    });
    const TS = sb.TVStratTabSession;
    assert.equal(TS.listTabStrategies().length, 1);
    TS.saveTabStrategy({ strategyName: 'Strat B', accountId: 'paper_temp_b', symbol: 'BTCUSD', res: '15', runMode: 'backtest' });
    assert.equal(TS.listTabStrategies().length, 2);
    assert.equal(TS.getTabStrategy().strategyName, 'Strat B');

    assert.equal(TS.setActiveTabStrategy('Strat A'), true);
    assert.equal(TS.getTabStrategy().strategyName, 'Strat A');

    const r = await TS.restoreTabStrategy();
    assert.equal(r.restored, true);
    assert.equal(r.count, 2);
    assert.ok(restoredNames.includes('Strat A') && restoredNames.includes('Strat B'));

    TS.removeTabStrategy('Strat B', 'paper_temp_b');
    assert.equal(TS.listTabStrategies().length, 1);
    assert.equal(TS.getTabStrategy().strategyName, 'Strat A');
});

test('launcher.listStrategyEntries discovers local, remote, default, and emitSignal scripts while skipping plain indicators', () => {
    const sb = loadFiles(['public/features/indicator_strategy/launcher.js'], {
        TVLocalStore: {
            getIndicators: () => ({
                'Plain Ind': '({ main: function() { return [1]; } })',
                'Hook Strat': '({ main: function() {}, signals: function() { return []; } })',
                'Emit Strat': '({ main: function() { strategy.buy(); } })',
            }),
        },
        ScriptRepoManager: {
            remoteIndicators: [{ name: 'Remote Strat', code: 'this.signals = () => []' }],
        },
        TVIndicatorStrategies: {
            def1: { name: 'Default Strat' },
        },
    });
    const entries = sb.TVStrategyLauncher.listStrategyEntries();
    const names = entries.map((e) => e.name);
    assert.ok(!names.includes('Plain Ind'));
    assert.ok(names.includes('Hook Strat'));
    assert.ok(names.includes('Emit Strat'));
    assert.ok(names.includes('Remote Strat'));
    assert.ok(names.includes('Default Strat'));
});
