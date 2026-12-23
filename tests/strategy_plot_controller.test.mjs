import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeStorage() {
    const m = new Map();
    return {
        writes: 0,
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)); },
        removeItem: (k) => { m.delete(k); },
    };
}

function loadScript(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Promise,
        setTimeout, clearTimeout, addEventListener: () => {}, ...extra
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('matchesCombo and buildIntervalsVisibilities normalize prefixes, 1D/D, and brokers strictly', () => {
    const { TVStrategyPlotController: PC } = loadScript('public/features/indicator_strategy/plot_controller.js');
    const entry = { symbol: 'THE 5%ERS:XAUUSD', baseSym: 'XAUUSD', res: 'D', broker: 'mt5', server: 'FivePercentOnline-Real' };
    assert.equal(PC.matchesCombo(entry, { symbol: 'XAUUSD', res: '1D', broker: 'mt5', server: 'FivePercentOnline-Real' }), true);
    assert.equal(PC.matchesCombo(entry, { symbol: 'XAUUSD', res: '5', broker: 'mt5', server: 'FivePercentOnline-Real' }), false);
    assert.equal(PC.matchesCombo(entry, { symbol: 'BTCUSD', res: '1D', broker: 'mt5', server: 'FivePercentOnline-Real' }), false);
    assert.equal(PC.matchesCombo(entry, { symbol: 'XAUUSD', res: '1D', broker: 'mt5', server: 'Deriv-Demo' }), false);

    assert.deepEqual(PC.buildIntervalsVisibilities('5').minutes, true);
    assert.equal(PC.buildIntervalsVisibilities('5').minutesTo, 5);
    assert.equal(PC.buildIntervalsVisibilities('60').hours, true);
    assert.equal(PC.buildIntervalsVisibilities('60').hoursFrom, 1);
    assert.equal(PC.buildIntervalsVisibilities('1D').days, true);
    assert.equal(PC.buildIntervalsVisibilities('W').weeks, true);
    assert.equal(PC.buildIntervalsVisibilities('M').months, true);
    assert.equal(PC.buildIntervalsVisibilities('5S').secondsFrom, 5);
});

test('syncActiveChart mounts only on matching combo, removes orphans, keeps Volume, supports 2 instances, and avoids LS writes on sync', async () => {
    const ls = makeStorage();
    const ss = makeStorage();
    let lsWrites = 0;
    const origSet = ls.setItem;
    ls.setItem = (k, v) => { lsWrites++; origSet(k, v); };

    let seq = 1;
    let curSym = 'NSE:NIFTY50-INDEX', curRes = '1D', curBroker = 'fyers', curServer = '';
    const studies = [
        { id: 'vol_1', name: 'Volume' },
        { id: 'orphan_1', name: 'EMA 3/30/200 Strategy Test' },
    ];
    const overrides = [];
    const chart = {
        symbol: () => curSym,
        resolution: () => curRes,
        getAllStudies: () => studies.slice(),
        createStudy: async (name) => {
            const id = `s_${seq++}`;
            studies.push({ id, name });
            return id;
        },
        removeEntity: (id) => {
            const i = studies.findIndex((s) => s.id === id);
            if (i >= 0) studies.splice(i, 1);
        },
        getStudyById: (id) => ({ applyOverrides: (ov) => overrides.push({ id, ov }) }),
    };

    const sb = loadScript('public/features/indicator_strategy/plot_controller.js', {
        localStorage: ls,
        sessionStorage: ss,
        tvWidget: { activeChart: () => chart },
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => ({ broker: curBroker, server: curServer }) },
        PaperTrading: { _meta: { accounts: [{ id: 'paper_1' }, { id: 'paper_2' }] } },
    });
    const PC = sb.TVStrategyPlotController;
    PC.register({ accountId: 'paper_1', strategyName: 'EMA 3/30/200 Strategy Test', symbol: 'BTCUSD', res: '5', broker: 'MT5@Deriv-Demo', plotEnabled: true });
    PC.register({ accountId: 'paper_2', strategyName: 'EMA 3/30/200 Strategy Test', symbol: 'BTCUSD', res: '5', broker: 'MT5@Deriv-Demo', plotEnabled: true });
    const writesAfterRegister = lsWrites;

    // On NIFTY50-INDEX 1D: orphan strategy removed, Volume kept
    await PC.syncActiveChart();
    assert.equal(lsWrites, writesAfterRegister, 'syncActiveChart must not write localStorage');
    assert.deepEqual(studies.map((s) => s.name), ['Volume']);

    // Switch to BTCUSD 5m on Deriv-Demo: BOTH instances mount cleanly with distinct IDs & visibility lock
    curSym = 'BTCUSD'; curRes = '5'; curBroker = 'mt5'; curServer = 'Deriv-Demo';
    await PC.syncActiveChart();
    const emaIds = studies.filter((s) => s.name === 'EMA 3/30/200 Strategy Test').map((s) => s.id);
    assert.equal(emaIds.length, 2);
    assert.notEqual(emaIds[0], emaIds[1]);
    assert.equal(overrides.length, 2);
    assert.equal(overrides[0].ov.intervalsVisibilities.minutesFrom, 5);

    // Re-sync creates zero duplicates
    await PC.syncActiveChart();
    assert.equal(studies.filter((s) => s.name === 'EMA 3/30/200 Strategy Test').length, 2);

    // Disabling plot on paper_1 removes only paper_1
    PC.setPlotEnabled('paper_1', false);
    await PC.syncActiveChart();
    assert.equal(studies.filter((s) => s.name === 'EMA 3/30/200 Strategy Test').length, 1);

    // Switching to BTCUSD 1m removes paper_2 too
    curRes = '1';
    await PC.syncActiveChart();
    assert.deepEqual(studies.map((s) => s.name), ['Volume']);
});

test('temp_paper supports distinct combo-keyed accounts while preserving legacy 1-arg ID', () => {
    const sb = loadScript('public/features/indicator_strategy/temp_paper.js', {
        PaperTrading: { _meta: { accounts: [] } },
    });
    const TP = sb.TVTempPaper;
    assert.equal(TP.getTempAccountId('EMA 3/30/200'), 'paper_temp_ema_3_30_200');
    const id1 = TP.getTempAccountId('EMA 3/30/200', { symbol: 'BTCUSD', res: '1', broker: 'Deriv-Demo' });
    const id2 = TP.getTempAccountId('EMA 3/30/200', { symbol: 'BTCUSD', res: '5', broker: 'Deriv-Demo' });
    const id3 = TP.getTempAccountId('EMA 3/30/200', { symbol: 'XAUUSD', res: '5', broker: 'FivePercentOnline-Real' });
    assert.equal(new Set([id1, id2, id3]).size, 3);
    const a1 = TP.ensureTempAccount('EMA 3/30/200', { combo: { symbol: 'BTCUSD', res: '1', broker: 'Deriv-Demo' } });
    const a2 = TP.ensureTempAccount('EMA 3/30/200', { combo: { symbol: 'BTCUSD', res: '5', broker: 'Deriv-Demo' } });
    assert.notEqual(a1.id, a2.id);
    assert.ok(a1.name.includes('BTCUSD 1'));
    assert.ok(a2.name.includes('BTCUSD 5'));

    // Removing combo 1 clears ONLY combo 1, leaving combo 2 untouched
    assert.equal(TP.removeTempAccount('EMA 3/30/200', { symbol: 'BTCUSD', res: '1', broker: 'Deriv-Demo' }), true);
    assert.equal(sb.PaperTrading._meta.accounts.length, 1);
    assert.equal(sb.PaperTrading._meta.accounts[0].id, a2.id);

    // syncSimResult respects explicit meta.accountId without spawning a duplicate legacy account
    TP.syncSimResult('EMA 3/30/200', { summary: { initialCapital: 100000, endingEquity: 100050 }, closedChains: [] }, { accountId: a2.id, symbol: 'BTCUSD', currency: 'USD' });
    assert.equal(sb.PaperTrading._meta.accounts.length, 1);
    assert.equal(sb.PaperTrading._meta.accounts[0].id, a2.id);
});

test('strategy_settings detects Symbol/TF/Server mismatches, formats 1D/D parity, renders banner, and switches TF cleanly', async () => {
    let curSym = 'NSE:NIFTY50-INDEX', curRes = '1D', curBroker = 'fyers', curServer = '';
    const savedCfgs = [];
    const rerunCalls = [];
    const events = [];
    const buf = { targetSym: 'BTCUSD', targetRes: '5', locked: true };
    const bridge = {
        getSelectedAccountId: () => 'paper_bt_1',
        getBuffer: () => buf,
        getRunMode: () => 'backtest',
        getSignalSource: () => 'headless',
        runAllCachedForStrategy: async (nm, o) => { rerunCalls.push({ nm, o }); },
    };
    const sb = loadScript('public/features/indicator_strategy/strategy_settings.js', {
        tvWidget: { activeChart: () => ({ symbol: () => curSym, resolution: () => curRes }) },
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => ({ broker: curBroker, server: curServer }) },
        TVIndicatorStrategyStore: {
            getConfigSync: () => ({ boundSymbol: 'BTCUSD', boundRes: '5', boundBroker: 'mt5', boundServer: 'Deriv-Demo' }),
            saveConfig: async (id, cfg) => { savedCfgs.push({ id, cfg }); },
        },
        TVStrategyPlotController: { register: () => {}, getEntry: () => null },
        TVBacktestAutoSync: { register: () => {} },
        FyersAPI: { showToast: () => {} },
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: (ev) => { events.push(ev.type); },
    });
    const SS = sb.TVStrategySettings;

    // Symbol + Timeframe + Server mismatch
    const mm = SS.getTargetMismatchInfo('EMA 3/30/200', bridge, 'paper_bt_1');
    assert.equal(mm.isMismatch, true);
    assert.deepEqual(Array.from(mm.reasons), ['Symbol', 'Timeframe', 'Server']);
    const html = SS.renderMismatchBanner(mm, 'EMA 3/30/200', bridge, 'paper_bt_1');
    assert.ok(html.includes('BTCUSD · 5m (Deriv-Demo)'));
    assert.ok(html.includes('NIFTY50-INDEX · 1D'));
    assert.ok(html.includes('tvss-mm-goto') && html.includes('tvss-mm-adopt'));

    // Same symbol/server, 1D vs D matches cleanly
    curSym = 'BTCUSD'; curRes = '5'; curBroker = 'mt5'; curServer = 'Deriv-Demo';
    assert.equal(SS.getTargetMismatchInfo('EMA 3/30/200', bridge, 'paper_bt_1').isMismatch, false);

    // Switching TF updates buf + store + triggers cached backtest rerun
    await SS.applyTargetChange('EMA 3/30/200', bridge, { res: '60' }, { accountId: 'paper_bt_1' });
    assert.equal(buf.targetRes, '60');
    assert.equal(savedCfgs[0].cfg.boundRes, '60');
    assert.equal(rerunCalls.length, 1);
    assert.equal(rerunCalls[0].o.res, '60');
    assert.equal(SS.fmtTf('60'), '1H');
    assert.equal(SS.fmtTf('D'), '1D');
    assert.ok(!events.includes('strategy_performance_updated'), 'must not dispatch partial strategy_performance_updated');
    assert.ok(events.includes('tv_strategy_chart_ctx_changed'));
});

test('syncPersistentMismatchBar attaches once above all subtabs, skips unchanged sig, and clears on match or non-strategy account', () => {
    let curSym = 'BTCUSD', curRes = '1D';
    let barEl = null;
    const inserted = [];
    const anchor = { parentNode: { insertBefore: (el) => { barEl = el; el.isConnected = true; inserted.push(el); } }, nextSibling: null };
    const slot = {
        querySelector: (sel) => {
            if (sel === '#tvss-persistent-mm-bar') return barEl;
            if (sel === '.tv-bp-subbar') return anchor;
            return null;
        },
        prepend: (el) => { barEl = el; el.isConnected = true; inserted.push(el); },
    };
    const mkEl = () => ({ id: '', dataset: {}, style: {}, innerHTML: '', isConnected: false, querySelector: () => null, remove() { this.isConnected = false; barEl = null; } });
    const bridge = { getBuffer: () => ({ targetSym: 'BTCUSD', targetRes: '5', locked: true }) };
    const sb = loadScript('public/features/indicator_strategy/strategy_settings.js', {
        document: { getElementById: () => null, createElement: mkEl, head: { appendChild: () => {} } },
        tvWidget: { activeChart: () => ({ symbol: () => curSym, resolution: () => curRes }) },
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => ({ broker: 'mt5', server: 'Deriv-Demo' }) },
        TVIndicatorStrategyStore: { getConfigSync: () => ({ boundSymbol: 'BTCUSD', boundRes: '5', boundBroker: 'mt5', boundServer: 'Deriv-Demo' }) },
        TVStrategyPlotController: { getEntry: () => null },
    });
    const SS = sb.TVStrategySettings;

    SS.syncPersistentMismatchBar(slot, 'EMA 3/30/200', bridge, 'paper_1');
    assert.ok(barEl && barEl.isConnected);
    assert.ok(barEl.innerHTML.includes('Timeframe mismatch') && barEl.innerHTML.includes('Go 5m ↗') && barEl.innerHTML.includes('Use Chart (1D)'));
    assert.equal(inserted.length, 1);

    // Same mismatch signature does not re-insert or clobber
    SS.syncPersistentMismatchBar(slot, 'EMA 3/30/200', bridge, 'paper_1');
    assert.equal(inserted.length, 1);

    // Matching chart removes bar cleanly
    curRes = '5';
    SS.syncPersistentMismatchBar(slot, 'EMA 3/30/200', bridge, 'paper_1');
    assert.equal(barEl, null);

    // Re-mismatch then non-strategy account clears bar cleanly
    curRes = '1D';
    SS.syncPersistentMismatchBar(slot, 'EMA 3/30/200', bridge, 'paper_1');
    assert.ok(barEl && barEl.isConnected);
    SS.syncPersistentMismatchBar(slot, '', bridge, 'paper_normal');
    assert.equal(barEl, null);
});

test('MT5 enforces per-server isolation across all modules while FYERS treats all accounts as same feed', () => {
    const { TVStrategyPlotController: PC } = loadScript('public/features/indicator_strategy/plot_controller.js');
    const { TVIndicatorStrategyRunner: R } = loadScript('public/features/indicator_strategy/runner.js');

    // MT5: different servers on identical symbol/TF MUST mismatch
    assert.equal(PC.matchesCombo(
        { symbol: 'XAUUSD', baseSym: 'XAUUSD', res: '5', broker: 'mt5', server: 'FivePercentOnline-Real' },
        { symbol: 'XAUUSD', res: '5', broker: 'mt5', server: 'Deriv-Demo' }
    ), false);
    assert.equal(R.checkStrategyCombo(
        { accountId: 'paper_1', indicatorName: 'EMA', boundSymbol: 'XAUUSD', boundRes: '5', boundBroker: 'mt5', boundServer: 'FivePercentOnline-Real' },
        { indicatorName: 'EMA', symbol: 'XAUUSD', resolution: '5', broker: 'mt5', server: 'Deriv-Demo' }
    ), false);

    // FYERS: different client/account IDs on identical symbol/TF MUST match (same market data)
    assert.equal(PC.matchesCombo(
        { symbol: 'NSE:NIFTY50-INDEX', baseSym: 'NIFTY50-INDEX', res: '5', broker: 'fyers', server: 'FY_ACC_A' },
        { symbol: 'NSE:NIFTY50-INDEX', res: '5', broker: 'fyers', server: 'FY_ACC_B' }
    ), true);
    assert.equal(R.checkStrategyCombo(
        { accountId: 'paper_1', indicatorName: 'EMA', boundSymbol: 'NIFTY50-INDEX', boundRes: '5', boundBroker: 'fyers', boundServer: 'FY_ACC_A' },
        { indicatorName: 'EMA', symbol: 'NSE:NIFTY50-INDEX', resolution: '5', broker: 'fyers', server: 'FY_ACC_B' }
    ), true);

    // strategy_settings: reads MT5 server from buf.cachedInfo.broker even when cfg.boundServer is empty
    let curFeed = { broker: 'mt5', server: 'Deriv-Demo' };
    let curSym = 'XAUUSD', curRes = '5';
    const sb = loadScript('public/features/indicator_strategy/strategy_settings.js', {
        tvWidget: { activeChart: () => ({ symbol: () => curSym, resolution: () => curRes }) },
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => curFeed },
        TVIndicatorStrategyStore: { getConfigSync: () => null },
        TVStrategyPlotController: { getEntry: () => null },
    });
    const mmMt5 = sb.TVStrategySettings.getTargetMismatchInfo('EMA', {
        getBuffer: () => ({ targetSym: 'XAUUSD', targetRes: '5', cachedInfo: { broker: 'MT5@FIVEPERCENTONLINE-REAL' } }),
    }, 'paper_temp_x');
    assert.equal(mmMt5.isMismatch, true);
    assert.deepEqual(Array.from(mmMt5.reasons), ['Server']);
    assert.ok(mmMt5.stratLabel.includes('FIVEPERCENTONLINE-REAL'));
    assert.ok(mmMt5.chartLabel.includes('Deriv-Demo'));

    // strategy_settings: FYERS accounts share same feed & hide client IDs behind "(FYERS)"
    curSym = 'NSE:NIFTY50-INDEX'; curRes = '5'; curFeed = { broker: 'fyers', server: 'FY_CLIENT_2' };
    const mmFyers = sb.TVStrategySettings.getTargetMismatchInfo('EMA', {
        getBuffer: () => ({ targetSym: 'NSE:NIFTY50-INDEX', targetRes: '5', cachedInfo: { broker: 'FYERS' } }),
    }, 'paper_temp_f');
    assert.equal(mmFyers.isMismatch, false);
    assert.equal(mmFyers.stratLabel, 'NIFTY50-INDEX · 5m (FYERS)');
    assert.equal(mmFyers.chartLabel, 'NIFTY50-INDEX · 5m (FYERS)');
});

test('plot_controller removes duplicate unowned copies of a managed strategy even on a matching chart', async () => {
    const code = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/plot_controller.js'), 'utf8');
    const studies = [
        { id: 's1', name: 'Trendline Breaks HA Strategy' },
        { id: 's2', name: 'Trendline Breaks HA Strategy' },
        { id: 'v1', name: 'Volume' },
    ];
    const removed = [];
    const sb = {
        window: null,
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        localStorage: { getItem: () => null, setItem: () => {} },
        sessionStorage: { getItem: () => null, setItem: () => {} },
        CustomEvent: class CustomEvent { constructor(t) { this.type = t; } },
        dispatchEvent: () => {},
        addEventListener: () => {},
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => ({ broker: 'mt5', server: 'Deriv-Demo' }) },
        tvWidget: {
            activeChart: () => ({
                symbol: () => 'DERIV:XAUUSD',
                resolution: () => '5',
                getAllStudies: () => studies.slice(),
                removeEntity: (id) => {
                    removed.push(id);
                    const i = studies.findIndex((s) => s.id === id);
                    if (i >= 0) studies.splice(i, 1);
                },
                getStudyById: () => null,
                createStudy: async () => 's3',
            }),
        },
    };
    sb.window = sb;
    vm.runInNewContext(code, sb);
    sb.TVStrategyPlotController.register({
        accountId: 'paper_temp_tl_xau_5',
        strategyName: 'Trendline Breaks HA Strategy',
        symbol: 'XAUUSD',
        res: '5',
        broker: 'mt5',
        server: 'Deriv-Demo',
        plotEnabled: true,
    });
    await sb.TVStrategyPlotController.syncActiveChart();
    assert.deepEqual(removed, ['s2']);
    assert.deepEqual(studies.map((s) => s.id), ['s1', 'v1']);
});

test('toggleStudyPlot hides duplicates safely, re-plots with global policy + external-plot-off, locks double-clicks, and emits ctx event after createStudy', async () => {
    const studies = [
        { id: 's1', name: 'Trendline Touch Retest Strategy' },
        { id: 's2', name: 'Trendline Touch Retest Strategy' },
        { id: 'v1', name: 'Volume' },
    ];
    const events = [];
    const patches = [];
    const createdArgs = [];
    let releaseCreate;
    let createCalls = 0;
    const chart = {
        symbol: () => 'DERIV:XAUUSD',
        resolution: () => '5',
        getAllStudies: () => studies.slice(),
        removeEntity: (id) => {
            const i = studies.findIndex((s) => s.id === id);
            if (i >= 0) studies.splice(i, 1);
        },
        getStudyById: () => null,
        createStudy: async (name, _force, _lock, inputs) => {
            createCalls++;
            createdArgs.push({ name, inputs });
            await new Promise((res) => { releaseCreate = res; });
            const id = `new_${createCalls}`;
            studies.push({ id, name });
            return id;
        },
    };
    const cp = loadScript('public/features/indicator_strategy/chain_protocol.js').TVChainProtocol;
    const buf = { name: 'Trendline Touch Retest Strategy', standalone: false, plotHidden: false, cachedBusy: true, headlessSignals: [{ time: 1 }], targetSym: 'DERIV:XAUUSD', targetRes: '5' };
    const sb = loadScript('public/features/indicator_strategy/plot_controller.js', {
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
        dispatchEvent: (ev) => events.push({ type: ev.type, detail: ev.detail, studyCount: studies.filter((s) => s.name === 'Trendline Touch Retest Strategy').length }),
        tvWidget: { activeChart: () => chart },
        TVIndicatorStrategyRunner: { getCurrentFeedMeta: () => ({ broker: 'mt5', server: 'Deriv-Demo' }) },
        TVChainProtocol: cp,
        TVHeadlessPine: {
            findLocalScriptSource: () => 'ok',
            parseScriptInputsMeta: () => [
                { id: 'in_execMode', name: 'Mode', type: 'text', options: ['Sequential', 'Overlapping'], defval: 'Sequential' },
                { id: 'in_maxOverlap', name: 'Max', type: 'integer', defval: 5 },
                { id: 'in_showLines', name: 'Show Original Indicator', type: 'bool', defval: true },
                { id: 'in_len', name: 'Length', type: 'integer', defval: 14 },
            ],
        },
        TVStrategyTesterBridge: {
            getBuffer: () => buf,
            getViewOpts: () => ({ allowConcurrentChains: true, maxConcurrentChains: 12, rangePreset: '1m', inputs: { in_len: 21 } }),
        },
        TVStratTabSession: {
            getTabStrategy: () => ({ strategyName: 'Trendline Touch Retest Strategy' }),
            patchTabStrategy: (p) => patches.push(p),
        },
    });
    const PC = sb.TVStrategyPlotController;
    PC.register({ accountId: 'paper_temp_tl', strategyName: 'Trendline Touch Retest Strategy', symbol: 'DERIV:XAUUSD', res: '5', broker: 'mt5', server: 'Deriv-Demo', plotEnabled: true });

    // 1. Hide removes BOTH duplicate copies, preserves buf/cachedBusy/signals, emits plot_toggle
    const h = await PC.toggleStudyPlot({ strategyName: 'Trendline Touch Retest Strategy', accountId: 'paper_temp_tl', buf });
    assert.deepEqual({ ...h }, { ok: true, plotted: false, removedCount: 2 });
    assert.equal(buf.plotHidden, true);
    assert.equal(buf.cachedBusy, true);
    assert.equal(buf.headlessSignals.length, 1);
    assert.deepEqual(studies.map((s) => s.id), ['v1']);
    assert.equal(patches[patches.length - 1].plotEnabled, false);
    assert.equal(events[events.length - 1].detail.reason, 'plot_toggle');
    assert.equal(events[events.length - 1].detail.plotEnabled, false);
    assert.equal(PC.shouldKeepBuffer('Trendline Touch Retest Strategy', buf), true);

    // 2. Plot back ON with concurrent double-click -> second call skipped; event fires AFTER createStudy resolves
    const evBefore = events.length;
    const p1 = PC.toggleStudyPlot({ strategyName: 'Trendline Touch Retest Strategy', accountId: 'paper_temp_tl', buf });
    const p2 = await PC.toggleStudyPlot({ strategyName: 'Trendline Touch Retest Strategy', accountId: 'paper_temp_tl', buf });
    assert.equal(p2.skipped, true, 'rapid second click must be skipped');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(events.length, evBefore, 'ctx_changed must not fire before createStudy finishes');
    releaseCreate();
    const r1 = await p1;
    assert.deepEqual({ ...r1 }, { ok: true, plotted: true });
    assert.equal(createCalls, 1);
    assert.equal(createdArgs[0].inputs.in_execMode, 'Overlapping');
    assert.equal(createdArgs[0].inputs.in_maxOverlap, 12);
    assert.equal(createdArgs[0].inputs.in_showLines, false);
    assert.equal(createdArgs[0].inputs.in_len, 21);
    assert.equal(events[events.length - 1].detail.plotEnabled, true);
    assert.equal(events[events.length - 1].studyCount, 1);
});

test('shouldKeepBuffer protects managed/tab/hidden strategies and strategy_panel_ui avoids duplicate progress text', () => {
    const sb = loadScript('public/features/indicator_strategy/plot_controller.js', {
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        TVStratTabSession: { getTabStrategy: () => ({ strategyName: 'SavedTab Strat' }) },
    });
    const PC = sb.TVStrategyPlotController;
    PC.register({ accountId: 'paper_temp_x', strategyName: 'Managed Strat', symbol: 'XAUUSD', res: '5', plotEnabled: false });
    assert.equal(PC.shouldKeepBuffer('SavedTab Strat', { standalone: false }), true);
    assert.equal(PC.shouldKeepBuffer('Managed Strat', { standalone: false }), true);
    assert.equal(PC.shouldKeepBuffer('Hidden Strat', { standalone: false, plotHidden: true }), true);
    assert.equal(PC.shouldKeepBuffer('Random Unmanaged', { standalone: false, plotHidden: false }), false);

    // strategy_panel_ui: #tvss-status stays concise (no duplicated streaming string + double %) and duplicate progress bars pruned
    const removedDups = [];
    const stEl = { textContent: '' };
    const progEl = {
        style: { display: '', width: '' },
        classList: { contains: () => false, toggle() {} },
        querySelector: () => ({ style: {}, textContent: '' }),
        remove() { removedDups.push('dup'); },
    };
    const slot = {
        querySelector: (s) => (s === '#tvsp-prog-bar' ? progEl : null),
        querySelectorAll: (s) => (s === '#tvsp-prog-bar' ? [progEl, progEl] : []),
        appendChild() {},
    };
    const uiSb = loadScript('public/features/indicator_strategy/strategy_panel_ui.js', {
        document: {
            getElementById: (id) => (id === 'tv-dock-slot-paper' ? slot : (id === 'tvss-status' ? stEl : null)),
            head: { appendChild() {} },
            createElement: () => progEl,
        },
        setInterval: () => 1,
        clearInterval: () => {},
    });
    uiSb.TVStrategyPanelUI.syncProgress(28, '2/3 Streaming 2015 · XAUUSD 5 (28%)...', { busy: true });
    assert.equal(removedDups.length, 1);
    assert.ok(!stEl.textContent.includes('28%'), 'footer status must not duplicate streaming percentage');
    assert.ok(stEl.textContent.includes('progress shown above'));
    uiSb.TVStrategyPanelUI.syncProgress(0, '');
});

test('tab_session persists rangePreset across reload and never prefixes fyers server as MT5@', async () => {
    const ss = makeStorage();
    const viewOpts = { rangePreset: 'default' };
    let registered = null;
    const sb = loadScript('public/features/indicator_strategy/tab_session.js', {
        sessionStorage: ss,
        localStorage: makeStorage(),
        TVStrategyTesterBridge: {
            getViewOpts: () => viewOpts,
            setSignalSource: () => {},
            setRunMode: async () => {},
            resolveDisplayCurrency: () => 'INR',
            openStandaloneTest: async () => {},
        },
        TVStrategyPlotController: { register: (e) => { registered = e; } },
        TVTempPaper: { ensureTempAccount: (_n, o) => ({ id: o.accountId || 'paper_temp_fy' }) },
        PaperTrading: { selectTabAccount: () => {} },
        TVBrokerPanel: { inspectedPaperAccountId: '' },
    });
    sb.TVStratTabSession.saveTabStrategy({
        strategyName: 'Trendline Touch Retest Strategy',
        accountId: 'paper_temp_fy',
        symbol: 'NSE:NIFTY50-INDEX',
        res: '5',
        broker: 'fyers',
        server: 'FY_CLIENT',
        plotEnabled: false,
        rangePreset: '1M',
    });
    assert.equal(sb.TVStratTabSession.getTabStrategy().rangePreset, '1m');
    const r = await sb.TVStratTabSession.restoreTabStrategy();
    assert.equal(r.restored, true);
    assert.equal(viewOpts.rangePreset, '1m');
    assert.equal(registered.broker, 'fyers');
});
