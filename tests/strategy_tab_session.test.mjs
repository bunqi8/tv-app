import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TS = require('../public/features/indicator_strategy/tab_session.js');
const TP = require('../public/features/indicator_strategy/temp_paper.js');

function makeStorage() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(String(k), String(v)); },
        removeItem: (k) => { m.delete(String(k)); },
        _map: m,
    };
}

test('TVStratTabSession remembers active strategy per tab, patches sub-tab, and clears cleanly on close', async () => {
    const ss = makeStorage();
    const ls = makeStorage();
    globalThis.sessionStorage = ss;
    globalThis.localStorage = ls;
    try {
        const saved = TS.saveTabStrategy({
            strategyName: 'Trendline Breaks HA Strategy',
            accountId: 'paper_temp_trendline_breaks_h_xauusd_5',
            symbol: 'DERIV:XAUUSD',
            res: '5',
            broker: 'mt5',
            server: 'Deriv-Demo',
            runMode: 'backtest',
            signalSource: 'tv_chart',
            plotEnabled: true,
            activeSub: 'strategy',
            dockOpen: true,
        });
        assert.equal(saved.strategyName, 'Trendline Breaks HA Strategy');
        assert.equal(saved.activeSub, 'strategy');
        assert.equal(TS.isDismissed('Trendline Breaks HA Strategy'), false);

        TS.patchTabStrategy({ strategyName: 'Trendline Breaks HA Strategy', activeSub: 'chains', plotEnabled: false });
        const patched = TS.getTabStrategy();
        assert.equal(patched.activeSub, 'chains');
        assert.equal(patched.plotEnabled, false);
        assert.equal(patched.symbol, 'DERIV:XAUUSD');

        // Unrelated strategy patch must not clobber active tab strategy
        TS.patchTabStrategy({ strategyName: 'Other Strategy', activeSub: 'positions' });
        assert.equal(TS.getTabStrategy().strategyName, 'Trendline Breaks HA Strategy');
        assert.equal(TS.getTabStrategy().activeSub, 'chains');

        // Mock full stack for cleanupTempStrategy
        const removedEntities = [];
        const deletedConfigs = [];
        const clearedSessions = [];
        const unregisteredSync = [];
        const unregisteredPlots = [];
        const plotEntries = [
            { accountId: 'paper_temp_trendline_breaks_h_xauusd_5', strategyName: 'Trendline Breaks HA Strategy' },
            { accountId: 'paper_temp_trendline_breaks_ha_strategy', strategyName: 'Trendline Breaks HA Strategy' },
            { accountId: 'paper_saved_keep', strategyName: 'Trendline Breaks HA Strategy' },
        ];
        globalThis.PaperTrading = {
            _meta: {
                accounts: [
                    { id: 'paper_default', name: 'Paper Simulator', ephemeral: false },
                    { id: 'paper_temp_trendline_breaks_h_xauusd_5', name: 'Temp 1', strategyName: 'Trendline Breaks HA Strategy', ephemeral: true },
                    { id: 'paper_temp_trendline_breaks_ha_strategy', name: 'Temp 2', strategyName: 'Trendline Breaks HA Strategy', ephemeral: true },
                    { id: 'paper_saved_keep', name: 'Saved', strategyName: 'Trendline Breaks HA Strategy', ephemeral: false },
                ],
            },
            _hotCache: {},
            _historyMemCache: new Map(),
            _tempLedgerMap: new Map(),
            _statsCache: new Map(),
            getTabAccountId: () => 'paper_temp_trendline_breaks_h_xauusd_5',
            selectTabAccount: () => {},
            notifyListeners: () => {},
        };
        let layoutSaves = 0;
        let mockStudies = [
            { id: 'st1', name: 'Trendline Breaks HA Strategy' },
            { id: 'st2', name: 'Trendline Breaks HA Strategy' },
            { id: 'st3', name: 'Volume' },
        ];
        globalThis.tvWidget = {
            saveChartToServer: () => { layoutSaves++; return Promise.resolve(); },
            activeChart: () => ({
                getAllStudies: () => mockStudies.slice(),
                removeEntity: (id) => { removedEntities.push(id); mockStudies = mockStudies.filter((s) => s.id !== id); },
            }),
        };
        globalThis.TVTempPaper = TP;
        globalThis.TVLiveSession = { clearSession: (n) => clearedSessions.push(n) };
        globalThis.TVBacktestAutoSync = { unregister: (n) => unregisteredSync.push(n) };
        globalThis.TVIndicatorStrategyStore = { deleteConfig: (id) => deletedConfigs.push(id) };
        globalThis.TVStrategyPlotController = {
            listEntries: () => plotEntries,
            unregister: (id) => unregisteredPlots.push(id),
        };
        ls.setItem('tv_active_strategy', 'Trendline Breaks HA Strategy');

        const res = TS.cleanupTempStrategy('Trendline Breaks HA Strategy', 'paper_temp_trendline_breaks_h_xauusd_5');
        assert.equal(res.removedAccounts, 2);
        assert.equal(res.removedStudies, 2);
        assert.equal(res.layoutSaved, true);
        assert.equal(layoutSaves, 1);
        assert.deepEqual(removedEntities, ['st1', 'st2']);
        assert.deepEqual(clearedSessions, ['Trendline Breaks HA Strategy']);
        assert.deepEqual(unregisteredSync, ['Trendline Breaks HA Strategy']);
        assert.equal(unregisteredPlots.includes('paper_saved_keep'), false, 'must keep Saved Paper account when closing Temp');
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 2, 'only default + saved remain');
        assert.equal(TS.getTabStrategy(), null);
        assert.equal(TS.isDismissed('Trendline Breaks HA Strategy'), true);
        assert.equal(ls.getItem('tv_active_strategy'), null);

        // Relaunch via + Test Strategy clears dismissed flag
        TS.saveTabStrategy({ strategyName: 'Trendline Breaks HA Strategy', accountId: 'paper_temp_trendline_breaks_h_xauusd_5', symbol: 'DERIV:XAUUSD', res: '5' });
        assert.equal(TS.isDismissed('Trendline Breaks HA Strategy'), false);
        assert.equal((await TS.restoreTabStrategy()).restored, true);
    } finally {
        delete globalThis.sessionStorage;
        delete globalThis.localStorage;
        delete globalThis.PaperTrading;
        delete globalThis.tvWidget;
        delete globalThis.TVTempPaper;
        delete globalThis.TVLiveSession;
        delete globalThis.TVBacktestAutoSync;
        delete globalThis.TVIndicatorStrategyStore;
        delete globalThis.TVStrategyPlotController;
    }
});

test('restoreTabStrategy skips dismissed strategy and prunes deleted saved account', async () => {
    const ss = makeStorage();
    globalThis.sessionStorage = ss;
    try {
        TS.saveTabStrategy({ strategyName: 'Saved Gone', accountId: 'paper_deleted_123', symbol: 'DERIV:XAUUSD', res: '5' });
        globalThis.PaperTrading = { getAccounts: () => [{ id: 'paper_default' }] };
        const r1 = await TS.restoreTabStrategy();
        assert.equal(r1.restored, false);
        assert.equal(r1.reason, 'account_deleted');
        assert.equal(TS.getTabStrategy(), null);

        // Even if active account fell back to paper_default, closing must still delete temp strategy & mark dismissed
        TS.saveTabStrategy({ strategyName: 'TempFallback', accountId: 'paper_temp_fallback', symbol: 'DERIV:XAUUSD', res: '5' });
        globalThis.PaperTrading = {
            _meta: { accounts: [{ id: 'paper_default', ephemeral: false }, { id: 'paper_temp_fallback', strategyName: 'TempFallback', ephemeral: true }] },
            _hotCache: {}, _historyMemCache: new Map(), _tempLedgerMap: new Map(), _statsCache: new Map(),
            getTabAccountId: () => 'paper_default', selectTabAccount: () => {}, notifyListeners: () => {},
        };
        globalThis.TVTempPaper = TP;
        const out = TS.cleanupTempStrategy('TempFallback', 'paper_default');
        assert.equal(out.removedAccounts, 1);
        assert.equal(TS.isDismissed('TempFallback'), true);
        assert.equal(TS.getTabStrategy(), null);

        // patchTabStrategy must NEVER clear dismissed flag
        TS.patchTabStrategy({ strategyName: 'TempFallback', runMode: 'backtest' });
        assert.equal(TS.isDismissed('TempFallback'), true);
    } finally {
        delete globalThis.sessionStorage;
        delete globalThis.PaperTrading;
        delete globalThis.TVTempPaper;
    }
});
