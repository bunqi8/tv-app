import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PA = require('../public/features/indicator_strategy/parity_audit.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');

test('compareSignals detects exact 100% match across overlapping window and ignores headless history outside chart window', () => {
    const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
    const chart = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
    ];
    const headless = [
        { time: t0 - 86400000 * 30, action: 'SELL', price: 40000 }, // outside chart overlap
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
    ];
    const p = PA.compareSignals(chart, headless);
    assert.equal(p.status, 'match');
    assert.equal(p.matched, 2);
    assert.equal(p.overlapChart, 2);
    assert.equal(p.overlapHeadless, 2);
    assert.equal(p.matchPct, 100);
});

test('compareSignals flags chart-only, headless-only, and price drifts with samples', () => {
    const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
    const chart = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
        { time: t0 + 600000, action: 'SELL', price: 45200 },
    ];
    const headless = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45250 }, // price diff
        { time: t0 + 450000, action: 'BUY', price: 45150 },   // headless only
    ];
    const p = PA.compareSignals(chart, headless);
    assert.equal(p.status, 'drift');
    assert.equal(p.missingInHeadless, 1);
    assert.equal(p.extraInHeadless, 1);
    assert.equal(p.priceDiffs, 1);
    assert.ok(p.samples.length === 3);
});

test('computeStrategyInsights calculates avg hold, L/S win rates, max DD duration, and warmup alignment', () => {
    const t0 = Date.UTC(2026, 0, 10, 0, 0, 0);
    const sim = {
        closedChains: [
            { direction: 'LONG', startTime: t0, endTime: t0 + 3600000, netPnL: 10 },
            { direction: 'LONG', startTime: t0 + 7200000, endTime: t0 + 14400000, netPnL: -5 },
            { direction: 'SHORT', startTime: t0 + 86400000, endTime: t0 + 90000000, netPnL: 15 },
        ],
        equitySeries: [
            { time: t0, equity: 100 },
            { time: t0 + 3600000, equity: 110 },
            { time: t0 + 14400000, equity: 105 },
            { time: t0 + 90000000, equity: 120 },
        ],
    };
    const ins = PA.computeStrategyInsights(sim, { startMs: Date.UTC(2026, 0, 1, 0, 0, 0), endMs: t0 + 90000000, barsCount: 5000 });
    assert.equal(ins.totalChains, 3);
    assert.equal(ins.longCount, 2);
    assert.equal(ins.longWinRate, 50);
    assert.equal(ins.shortWinRate, 100);
    assert.equal(ins.expectancy, 6.67);
    assert.equal(ins.idleWarmupDays, 9);
    assert.equal(ins.maxDdDurationMs, 90000000 - 3600000);
});

test('resolveDateWindow handles 200,000+ signal timestamps without stack overflow', () => {
    const big = new Array(200000);
    const t0 = Date.UTC(2012, 0, 1, 0, 0, 0);
    for (let i = 0; i < big.length; i++) big[i] = t0 + i * 300000;
    const win = TM.resolveDateWindow('default', '', '', true, big);
    assert.equal(win.startMs, t0);
    const win1y = TM.resolveDateWindow('1Y', '', '', false, big);
    assert.ok(win1y.startMs > win.startMs);
});

test('tester_patches wraps checkStrategyPresence so legacy instances.size === 0 never destroys live signals() studies', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_patches.js'), 'utf8');
    assert.ok(src.includes('function patchPresence(bridge)'), 'must wrap StrategyTesterUI.checkStrategyPresence');
    assert.ok(src.includes('if (bridge.hasActiveBuffer?.()) return;'), 'must skip legacy destroyAll when bridge-managed study is active');
});

test('broker_panel and bulk_order_ledger show year when timestamp year differs from current year', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const bp = fs.readFileSync(path.resolve('public/features/broker_panel.js'), 'utf8');
    const blk = fs.readFileSync(path.resolve('public/features/bulk_order_ledger.js'), 'utf8');
    assert.ok(bp.includes('const showYear = yrFmt.format(new Date(effMs)) !== curYr;'), 'formatHistoryTime must include year when different from current year');
    assert.ok(bp.includes('const showYear = d.getFullYear() !== new Date().getFullYear();'), 'fmtTimeCell must include year when different');
    assert.ok(blk.includes('const showYear = d.getFullYear() !== new Date().getFullYear();'), 'bulk_order_ledger _fmtTime must include year when different');
});

test('tester_bridge and launcher support standalone backtest, target lock, chart events, and clean multi-strategy exit', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const tb = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const ln = fs.readFileSync(path.resolve('public/features/indicator_strategy/launcher.js'), 'utf8');
    assert.ok(tb.includes('if (buf && buf.standalone) continue;'), 'standalone backtests must survive chart removal purge');
    assert.ok(tb.includes('onSymbolChanged') && tb.includes('onIntervalChanged'), 'bridge must subscribe to symbol/interval changes');
    assert.ok(tb.includes('toggleTargetLock') && tb.includes('closeStrategy') && tb.includes('switchStrategy'));
    assert.ok(ln.includes('openModal') && ln.includes('listLocalStrategies') && ln.includes('listCachedTargets'));
});

test('bridge_ui formats DD/MM/YY table dates with auto-year, hides duplicate docked actions, and enables scroll-collapse', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const bui = require('../public/features/indicator_strategy/bridge_ui.js');
    assert.equal(bui.fmtTableDate('10/12/26, 5:30 am'), 'Dec 10, 5:30 AM');
    assert.equal(bui.fmtTableDate('21/07/21, 5:30 am'), 'Jul 21, 2021, 5:30 AM');
    const src = fs.readFileSync(path.resolve('public/features/indicator_strategy/bridge_ui.js'), 'utf8');
    assert.ok(src.includes(':not(.detached) .st-actions'), 'must hide duplicate inner Popout/Maximize buttons when docked');
    assert.ok(src.includes('tv-st-scrolled'), 'must collapse toolbar smoothly on scroll');
    const popSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/dock_popout.js'), 'utf8');
    assert.ok(popSrc.includes("['mt5', 'fyers', 'paper']"), 'universal popout must cover mt5, fyers, and paper');
    const setSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(setSrc.includes('parseScriptInputs') && spuiSrc.includes('tvss-cap') && spuiSrc.includes('tvss-lots'));
});

test('paper_strategy_tabs merges Analytics into P&L and keeps Chains/Strategy with Paper Backtest/Live/Replay modes', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const pst = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(pst.includes("id: 'chains'") && pst.includes("id: 'strategy'") && !pst.includes("id: 'analytics'"), 'separate Analytics sub-tab must be retired and merged into P&L');
    assert.ok(pst.includes('tv-pst-pnl-diag') && pst.includes('injectPnlDiagnostics'), 'strategy diagnostics must inject into native P&L tab');
    const settingsSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    assert.ok(settingsSrc.includes('sum.winRate') && settingsSrc.includes('sum.profitFactor'), 'Card 1 KPIs must read sim.summary');
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(spuiSrc.includes('data-rm="backtest"') && spuiSrc.includes('data-rm="live"') && spuiSrc.includes('data-rm="replay"'));
    const dock = fs.readFileSync(path.resolve('public/features/bottom_dock.js'), 'utf8');
    assert.ok(dock.includes('TVPaperStrategyTabs.isUnifiedMode()'), 'bottom_dock must hide separate Strategy tab in unified mode');
    const runner = fs.readFileSync(path.resolve('public/features/indicator_strategy/runner.js'), 'utf8');
    assert.ok(runner.includes("if (rm === 'backtest') continue;") && runner.includes("if (rm === 'replay' && (!inReplay || !allowReplayBar)) continue;"));
    const bp = fs.readFileSync(path.resolve('public/features/broker_panel.js'), 'utf8');
    assert.ok(bp.includes("btn.classList.contains('tv-pst-subtab')"), 'broker_panel pointerdown/click must ignore tv-pst-subtab so clicks never re-render away');
    assert.ok(pst.includes("addEventListener('pointerdown'"), 'tv-pst-subtab must stop pointerdown propagation');
});

test('compareSignals matches daily bars by UTC trading date (00:00Z cache vs 23:05Z TV stamp)', () => {
    const chart = [
        { time: Date.parse('2026-09-08T23:05:00.000Z'), action: 'SELL', price: 4349.91 },
        { time: Date.parse('2026-09-09T23:05:00.000Z'), action: 'BUY', price: 4394.27 },
    ];
    const headless = [
        { time: Date.parse('2026-09-08T00:00:00.000Z'), action: 'SELL', price: 4349.91 },
        { time: Date.parse('2026-09-10T00:00:00.000Z'), action: 'CLOSE', price: 4315.26 },
    ];
    const p = PA.compareSignals(chart, headless, { resolution: '1D' });
    assert.equal(p.dailyMode, true);
    assert.equal(p.matched, 1);
    assert.equal(p.missingInHeadless, 1);
    assert.equal(p.extraInHeadless, 0);
    assert.equal(p.matchPct, 50);
});

test('resolveDateWindow anchors default and 1Y ranges to barWindow rather than first signal or wall clock', () => {
    const bw = { startMs: Date.parse('2020-07-14T00:00:00.000Z'), endMs: Date.parse('2026-12-18T00:00:00.000Z') };
    const sigTimes = [Date.parse('2021-07-21T00:00:00.000Z'), Date.parse('2026-12-10T00:00:00.000Z')];
    const winAll = TM.resolveDateWindow('default', '', '', true, sigTimes, bw);
    assert.equal(new Date(winAll.startMs).toISOString().slice(0, 10), '2020-07-14');
    assert.equal(new Date(winAll.endMs).toISOString().slice(0, 10), '2026-12-18');
    assert.equal(new Date(winAll.firstTradeMs).toISOString().slice(0, 10), '2021-07-21');
    assert.equal(new Date(winAll.lastTradeMs).toISOString().slice(0, 10), '2026-12-10');
});

test('computeStrategyInsights includes open chain start time in lastSignalMs', () => {
    const sim = {
        closedChains: [{ direction: 'SHORT', startTime: Date.parse('2026-11-10T00:00:00Z'), endTime: Date.parse('2026-12-09T00:00:00Z'), netPnL: 10 }],
        openChains: [{ direction: 'SHORT', startTime: Date.parse('2026-12-10T00:00:00Z'), netPnL: 0 }],
        equitySeries: [],
    };
    const ins = PA.computeStrategyInsights(sim, { startMs: Date.parse('2020-07-14T00:00:00Z'), endMs: Date.parse('2026-12-18T00:00:00Z'), barsCount: 2000 });
    assert.equal(new Date(ins.lastSignalMs).toISOString().slice(0, 10), '2026-12-10');
});

test('runner normalizes 1D/1W/1M resolution aliases and tester_bridge never interleaves chart signals onto headless', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const runnerSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/runner.js'), 'utf8');
    const bridgeSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(runnerSrc.includes("s === '1D'"), 'runner must normalize 1D -> D');
    assert.ok(bridgeSrc.includes('buf.headlessActive = true;'), 'bridge must lock headless single source of truth');
    assert.ok(!bridgeSrc.includes('for (const s of (buf.chartSignals || [])) fresh.set('), 'must NOT interleave chart signals onto headless');
});

test('broker_panel paged history staleness never loops when memHistory > pageSize and strategy subtabs use slot delegation', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const bpSrc = fs.readFileSync(path.resolve('public/features/broker_panel.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(!bpSrc.includes('(this.paperPagedHistory.items || []).length < memHistory.length'), 'must NOT compare single-page items.length against full memHistory.length');
    assert.ok(bpSrc.includes('const expectedPageLen = Math.min(memHistory.length, pagedSize);'), 'must bound expected page length by pagedSize');
    assert.ok(bpSrc.includes('this._paperPageBlocked'), 'must guard paged history fetch with retry backoff');
    assert.ok(bpSrc.includes('needLargerPage'), 'P&L must upgrade page size when cached page is smaller than 400');
    assert.ok(pstSrc.includes('slot._tvPstDelegated'), 'paper_strategy_tabs must delegate events on slot so DOM replacement never drops clicks');
    assert.ok(pstSrc.includes("b.classList.toggle('active', b.getAttribute('data-subtab') === curNat);"), 'hidePane must restore native active tab pill');
});

test('strategy execution is strictly Paper-only across all modes with zero broker order calls', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = path.resolve('public/features/indicator_strategy');
    for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.js')) continue;
        const src = fs.readFileSync(path.join(dir, file), 'utf8');
        assert.ok(!/MT5API\.(place|modify|close|cancel)/i.test(src), `${file} must never call MT5API order methods`);
        assert.ok(!/FyersAPI\.(place|modify|close|cancel|send)/i.test(src), `${file} must never call FyersAPI order methods`);
    }
    const spuiSrc = fs.readFileSync(path.join(dir, 'strategy_panel_ui.js'), 'utf8');
    assert.ok(spuiSrc.includes('● Live') && spuiSrc.includes('▶ Replay'), 'UI must clearly label Live / Replay');
    assert.ok(spuiSrc.includes('Paper Only') && spuiSrc.includes('Zero broker orders'), 'UI must show explicit Paper Only safety badge');

    const Runner = require('../public/features/indicator_strategy/runner.js');
    const Store = require('../public/features/indicator_strategy/store.js');
    const M = require('../public/features/indicator_strategy/chain_math.js');
    const placed = [];
    const prevPT = globalThis.PaperTrading;
    const prevStore = globalThis.TVIndicatorStrategyStore;
    const prevMath = globalThis.TVIndicatorStrategyMath;
    try {
        globalThis.TVIndicatorStrategyMath = M;
        globalThis.TVIndicatorStrategyStore = Store;
        globalThis.PaperTrading = {
            getAccountById: (id) => ({ id, name: 'Mock', balance: 10000, initialBalance: 10000 }),
            getPositions: () => [],
            placeOrder: (p) => { placed.push(p); return { success: true, ticket: 1 }; },
            closePosition: () => ({ success: true }),
        };
        await Store.saveConfig('mt5_12345678', { enabled: true, indicatorName: 'Blocked Broker Strat', ruleMode: 'hook', runMode: 'live', warmupBars: 0, fixedLots: 0.01 });
        const blocked = Runner.emitSignal('Blocked Broker Strat', { time: Date.now(), close: 100 }, { action: 'BUY' }, { symbol: 'XAUUSD' });
        assert.equal(blocked, 0, 'non-paper accountId must be strictly blocked');
        assert.equal(placed.length, 0);
        await Store.deleteConfig('mt5_12345678');
    } finally {
        globalThis.PaperTrading = prevPT;
        globalThis.TVIndicatorStrategyStore = prevStore;
        globalThis.TVIndicatorStrategyMath = prevMath;
    }
});

test('Backtest/Paper Live/Paper Replay are mutually exclusive, Temp Paper configs stay ephemeral, and Strategy tab uses full-width grid', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = path.resolve('public/features/indicator_strategy');
    const runnerSrc = fs.readFileSync(path.join(dir, 'runner.js'), 'utf8');
    const storeSrc = fs.readFileSync(path.join(dir, 'store.js'), 'utf8');
    const bridgeUiSrc = fs.readFileSync(path.join(dir, 'bridge_ui.js'), 'utf8');
    const settingsSrc = fs.readFileSync(path.join(dir, 'strategy_settings.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.join(dir, 'paper_strategy_tabs.js'), 'utf8');

    assert.ok(runnerSrc.includes("if (rm === 'live' && inReplay) continue;"), 'live mode must pause during Bar Replay');
    assert.ok(runnerSrc.includes("if (rm === 'replay' && (!inReplay || !allowReplayBar)) continue;"), 'replay mode must ignore live non-replay ticks and pre-cut warmup bars');
    assert.ok(storeSrc.includes("rec.accountId.startsWith('paper_temp_')"), 'paper_temp_* runtime configs must stay in-memory only');
    const spuiSrc = fs.readFileSync(path.join(dir, 'strategy_panel_ui.js'), 'utf8');
    assert.ok(spuiSrc.includes('grid-template-columns:minmax(275px,1.08fr) minmax(250px,0.96fr) minmax(285px,1.16fr)') && !spuiSrc.includes('max-width:760px'), 'Strategy panel must fill full width with 3 balanced cards');
    assert.ok(!settingsSrc.includes('tvss-open-paper'), 'must not render duplicate Open in Paper button inside Paper');
    assert.ok(spuiSrc.includes('tvsp-topbar') && pstSrc.includes('TVStrategyPanelUI'), 'Strategy tab must render unified top bar via TVStrategyPanelUI');

    const M = require('../public/features/indicator_strategy/chain_math.js');
    assert.equal(M.normalizeConfig({ enabled: true, runMode: 'replay' }).runMode, 'replay', 'normalizeConfig must preserve runMode=replay');
    assert.equal(M.normalizeConfig({ enabled: true, runMode: 'live' }).runMode, 'live', 'normalizeConfig must preserve runMode=live');
    assert.equal(M.normalizeConfig({ enabled: false, runMode: 'backtest' }).runMode, 'backtest', 'normalizeConfig must preserve runMode=backtest');
});

test('Strategy Launcher defaults Plot OFF for Backtest / ON for Live & Replay and invokes real Bar Replay / Paper Live actions', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const launcher = require('../public/features/indicator_strategy/launcher.js');
    assert.equal(launcher.MODE_META.backtest.defaultPlot, false);
    assert.equal(launcher.MODE_META.live.defaultPlot, true);
    assert.equal(launcher.MODE_META.replay.defaultPlot, true);
    const lSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/launcher.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(lSrc.includes('TVBarReplay?.openPanel?.()'), 'launcher must open Bar Replay panel cleanly');
    assert.ok(pstSrc.includes('TVBarReplay?.openPanel?.()') && !pstSrc.includes('toggleReplay'), 'paper_strategy_tabs must call openPanel() not nonexistent toggleReplay()');
    assert.ok(lSrc.includes("startsWith('paper_')"), 'launcher account list must strictly allow paper_* only');
    assert.ok(lSrc.includes('pt.selectTabAccount(paperAccId, false)'), 'launcher must activate selected Paper account on this tab');
    assert.ok(lSrc.includes("if (chosenMode !== 'backtest' && paperAccId && tp.resetModeScope) tp.resetModeScope(paperAccId, chosenMode);"), 'Live/Replay launch must reset ONLY the targeted mode scope (never wipe Backtest)');
    const tbSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(tbSrc.includes("if (tp && res && curRm === 'backtest'") && tbSrc.includes('isDismissed'), 'syncSimResult must NEVER overwrite Temp Paper ledger during Paper Live/Replay or after close');
});

test('Signal Source toggle isolates TV Chart Only from Headless and summarizeSignals computes side-by-side totals', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const sum = PA.summarizeSignals([
        { time: Date.parse('2025-01-01T00:00:00Z'), action: 'BUY', price: 100 },
        { time: Date.parse('2025-01-05T00:00:00Z'), action: 'CLOSE', price: 110 },
        { time: Date.parse('2025-01-10T00:00:00Z'), action: 'SELL', price: 108 },
    ]);
    assert.equal(sum.count, 3);
    assert.equal(sum.buy, 1);
    assert.equal(sum.sell, 1);
    assert.equal(sum.close, 1);

    const tbSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(tbSrc.includes('getSignalSource') && tbSrc.includes('setSignalSource') && tbSrc.includes('opts.compareOnly'), 'tester_bridge must gate headless via signalSource and support compareOnly');
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    const syncSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/snapshot_sync.js'), 'utf8');
    assert.ok(spuiSrc.includes('renderLedgerCardsHtml') && spuiSrc.includes('tv-pst-compare-btn') && syncSrc.includes("card('headless'") && syncSrc.includes("card('tv_chart'") && syncSrc.includes('data-src="${src}"'), 'Strategy tab must expose Headless/TV Chart internal ledger cards and Compare button');
    const paSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/parity_audit.js'), 'utf8');
    assert.ok(paSrc.includes('TV Chart Rendered') && paSrc.includes('Headless Internal') && paSrc.includes('tv-parity-run-hl'), 'Parity Audit modal must render side-by-side comparison and snapshot button');
});

test('TVLiveSession hides pre-start chains in Live/Replay and draws a disableUndo vertical divider line', () => {
    const LS = require('../public/features/indicator_strategy/live_session.js');
    const shapes = [];
    const removed = [];
    globalThis.tvWidget = {
        activeChart: () => ({
            createShape: (pt, opts) => { shapes.push({ pt, opts }); return 'shp_1'; },
            removeEntity: (id) => { removed.push(id); },
        }),
    };
    const cut = Date.parse('2026-12-20T00:00:00Z');
    LS.startSession('Demo Live Strat', 'live', cut);
    assert.equal(shapes.length, 1);
    assert.equal(shapes[0].opts.shape, 'vertical_line');
    assert.equal(shapes[0].opts.disableUndo, true);
    assert.equal(shapes[0].opts.disableSave, true);

    const open = [{ startTime: cut - 86400000 }, { startTime: cut + 60000 }];
    const closed = [{ startTime: cut - 500000 }, { startTime: cut - 10000 }, { startTime: cut + 120000 }];
    const f = LS.filterChains('Demo Live Strat', open, closed);
    assert.equal(f.open.length, 1);
    assert.equal(f.closed.length, 1);
    assert.equal(f.hiddenCount, 3);

    LS.setShowPreStart('Demo Live Strat', true);
    assert.equal(LS.filterChains('Demo Live Strat', open, closed).closed.length, 3);

    LS.clearSession('Demo Live Strat');
    assert.deepEqual(removed, ['shp_1']);
    delete globalThis.tvWidget;
});

test('signalDedupKey ignores shifting chainId and summarizeSignals computes real chains and netProfit', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const k1 = TM.signalDedupKey({ time: 1700000000000, action: 'BUY', chainId: 'EMA1', tag: 'x' });
    const k2 = TM.signalDedupKey({ time: 1700000000000, action: 'BUY', chainId: 'EMA42', tag: 'x' });
    assert.equal(k1, k2, 'TV lazy-load chainId renumbering must deduplicate');

    const prevTM = globalThis.TVStrategyTesterMath;
    try {
        globalThis.TVStrategyTesterMath = TM;
        const s = PA.summarizeSignals([
            { time: Date.parse('2025-01-01T00:00:00Z'), action: 'BUY', chainId: 'E1', tag: 't', price: 100 },
            { time: Date.parse('2025-01-01T00:00:00Z'), action: 'BUY', chainId: 'E9', tag: 't', price: 100 },
            { time: Date.parse('2025-01-05T00:00:00Z'), action: 'CLOSE', chainId: 'E1', tag: 't', price: 150 },
        ], { allowConcurrentChains: false, initialCapital: 100000, fixedLots: 1 }, 'TestStrat');
        assert.equal(s.count, 2, 'duplicate BUY must be removed');
        assert.equal(s.dupes, 1);
        assert.equal(s.chains, 1, 'summarizeSignals must pass strategyName and return 1 real chain');
        assert.equal(s.netPnL, 50, 'summarizeSignals must read summary.netProfit (+50)');
    } finally {
        globalThis.TVStrategyTesterMath = prevTM;
    }

    const paSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/parity_audit.js'), 'utf8');
    assert.ok(paSrc.includes("parity.status === 'pending' ?"), 'must not claim Zero mismatches when headless has 0 signals');
    const ssSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(ssSrc.includes('ls.filterChains(') && spuiSrc.includes("m.isLiveOrRep ? 'Live' : 'Chains'"), 'Strategy tab Card 1 must filter chains cleanly in Live/Replay mode');
});

test('Strategy-Only lock blocks manual orders and enforces strict indicator/symbol/broker/server/TF combo', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const Runner = require('../public/features/indicator_strategy/runner.js');
    const Store = require('../public/features/indicator_strategy/store.js');
    const prevStore = globalThis.TVIndicatorStrategyStore;
    const prevTE = globalThis.TradingEngine;
    try {
        globalThis.TVIndicatorStrategyStore = Store;
        // 1. Temp account always blocks manual orders
        assert.equal(Runner.checkManualOrderGuard('paper_temp_demo', {}).ok, false);
        assert.equal(Runner.checkManualOrderGuard('paper_temp_demo', { _strategyExec: true }).ok, true);
        // 2. Saved strategy-bound account blocks manual orders & rejects mismatched combos
        const cfg = {
            accountId: 'paper_strat_1',
            indicatorName: 'EMA Strat',
            enabled: true,
            runMode: 'live',
            strategyOnlyLock: true,
            boundSymbol: 'BTCUSD',
            boundRes: 'D',
            boundBroker: 'mt5',
            boundServer: 'Deriv-Demo',
        };
        await Store.saveConfig('paper_strat_1', cfg);
        assert.equal(Runner.checkManualOrderGuard('paper_strat_1', {}).ok, false);
        assert.equal(Runner.checkManualOrderGuard('paper_default', {}).ok, true);
        assert.equal(Runner.checkStrategyCombo(cfg, { indicatorName: 'EMA Strat', symbol: 'DERIV:BTCUSD', resolution: '1D', broker: 'mt5', server: 'Deriv-Demo' }), true);
        assert.equal(Runner.checkStrategyCombo(cfg, { indicatorName: 'Other Strat', symbol: 'DERIV:BTCUSD', resolution: '1D', broker: 'mt5', server: 'Deriv-Demo' }), false);
        assert.equal(Runner.checkStrategyCombo(cfg, { indicatorName: 'EMA Strat', symbol: 'DERIV:XAUUSD', resolution: '1D', broker: 'mt5', server: 'Deriv-Demo' }), false);
        assert.equal(Runner.checkStrategyCombo(cfg, { indicatorName: 'EMA Strat', symbol: 'DERIV:BTCUSD', resolution: '15', broker: 'mt5', server: 'Deriv-Demo' }), false);
        assert.equal(Runner.checkStrategyCombo(cfg, { indicatorName: 'EMA Strat', symbol: 'DERIV:BTCUSD', resolution: '1D', broker: 'mt5', server: 'Deriv-Real' }), false);
        await Store.deleteConfig('paper_strat_1');

        // 3. activatePaperModeForStrategy invokes TradingEngine.setBrokerMode('paper', id)
        let called = null;
        globalThis.TradingEngine = { setBrokerMode: (b, id) => { called = { b, id }; } };
        Runner.activatePaperModeForStrategy('paper_temp_ema');
        assert.deepEqual(called, { b: 'paper', id: 'paper_temp_ema' });
    } finally {
        globalThis.TVIndicatorStrategyStore = prevStore;
        globalThis.TradingEngine = prevTE;
    }

    const paSrc = fs.readFileSync(path.resolve('public/features/paper_accounts.js'), 'utf8');
    const guardMatches = (paSrc.match(/checkManualOrderGuard/g) || []).length;
    assert.ok(guardMatches >= 5, `paper_accounts.js must guard all 5 order/position mutation methods (found ${guardMatches})`);
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(pstSrc.includes('Strategy-Only'), 'Paper bar must display Strategy-Only lock badge');
});

test('TVLiveSession persists Live mode across reloads, runs deterministic offline catch-up, and exposes chart bar picker', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const LS = require('../public/features/indicator_strategy/live_session.js');
    const idxSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/index.js'), 'utf8');
    assert.ok(idxSrc.includes('hydrateSessions') && idxSrc.indexOf('hydrateSessions') < idxSrc.indexOf('TVStrategyTesterBridge?.init'), 'must hydrate live sessions BEFORE tester_bridge init');
    assert.ok(idxSrc.includes('restoreSessionsIntoRuntime'), 'must restore Live/Replay sessions into runtime on boot');

    const prevTM = globalThis.TVStrategyTesterMath;
    const prevTP = globalThis.TVTempPaper;
    const prevBr = globalThis.TVStrategyTesterBridge;
    const synced = [];
    try {
        globalThis.TVStrategyTesterMath = TM;
        globalThis.TVTempPaper = {
            getTempAccountId: () => 'paper_temp_catchup',
            syncSimResult: (name, sim) => synced.push({ name, closed: sim.closedChains.length, open: sim.openChains.length, net: sim.summary.netProfit }),
        };
        globalThis.TVStrategyTesterBridge = {
            getBuffer: () => ({ targetSym: 'BTCUSD', chartSignals: [] }),
            getViewOpts: () => ({ allowConcurrentChains: false, initialCapital: 100000, fixedLots: 1 }),
            resolveDisplayCurrency: () => 'USD',
        };
        const cut = Date.parse('2026-12-10T00:00:00Z');
        LS.startSession('CatchUp Strat', 'live', cut, { drawMarker: false, accountId: 'paper_temp_catchup', symbol: 'BTCUSD', res: 'D' });
        const raw = [
            { time: Date.parse('2026-12-01T00:00:00Z'), action: 'BUY', chainId: 'OLD', tag: 't', price: 90 },
            { time: Date.parse('2026-12-05T00:00:00Z'), action: 'CLOSE', chainId: 'OLD', tag: 't', price: 95 },
            { time: Date.parse('2026-12-12T00:00:00Z'), action: 'BUY', chainId: 'L1', tag: 't', price: 100 },
            { time: Date.parse('2026-12-15T00:00:00Z'), action: 'CLOSE', chainId: 'L1', tag: 't', price: 125 },
        ];
        const res = LS.syncLiveCatchUp('CatchUp Strat', raw);
        assert.deepEqual(res, { signals: 2, closed: 1, open: 0 }, 'catch-up must replay ONLY missed post-start signals');
        assert.equal(synced.length, 1);
        assert.equal(synced[0].net, 25);
        LS.clearSession('CatchUp Strat');
    } finally {
        globalThis.TVStrategyTesterMath = prevTM;
        globalThis.TVTempPaper = prevTP;
        globalThis.TVStrategyTesterBridge = prevBr;
    }

    assert.equal(typeof LS.startSelectBarOnChart, 'function');
    const lSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/launcher.js'), 'utf8');
    assert.ok(lSrc.includes('tv-sl-pick-bar') && lSrc.includes('startSelectBarOnChart'), 'launcher must expose Pick on Chart alongside date picker');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(pstSrc.includes('tv-bp-fund-btn') && pstSrc.includes('tv-bp-paper-dep-in'), 'must disable exact broker_panel Paper fund/order buttons');
});

test('connection_health never blames MT5/FYERS for Paper rejections and Saved Paper catch-up is idempotent', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const chSrc = fs.readFileSync(path.resolve('public/features/connection_health.js'), 'utf8');
    assert.ok(chSrc.includes('isPaperMsg') && chSrc.includes('strategy-only'), 'connection_health must ignore Paper/Strategy-only order errors');
    assert.ok(chSrc.includes('inPaperMode'), 'connection_health must not mark MT5 ERR! when in Paper mode without explicit real broker name');

    const LS = require('../public/features/indicator_strategy/live_session.js');
    const Store = require('../public/features/indicator_strategy/store.js');
    const ChainM = require('../public/features/indicator_strategy/chain_math.js');
    const executed = [];
    const prevStore = globalThis.TVIndicatorStrategyStore;
    const prevM = globalThis.TVIndicatorStrategyMath;
    const prevR = globalThis.TVIndicatorStrategyRunner;
    const prevTM = globalThis.TVStrategyTesterMath;
    try {
        globalThis.TVIndicatorStrategyStore = Store;
        globalThis.TVIndicatorStrategyMath = ChainM;
        globalThis.TVStrategyTesterMath = TM;
        globalThis.TVIndicatorStrategyRunner = {
            syncRuntimeFromPaper: () => ({ state: {} }),
            executeIntents: (accId, _c, sym, px, intents) => { executed.push({ accId, sym, px, intents }); return [1]; },
        };
        await Store.saveConfig('paper_saved_cu', { indicatorName: 'DayLater', enabled: true, runMode: 'live', strategyOnlyLock: true });
        LS.startSession('DayLater', 'live', Date.parse('2026-12-18T00:00:00Z'), { drawMarker: false, accountId: 'paper_saved_cu', symbol: 'BTCUSD', res: 'D' });
        const missed = [
            { time: Date.parse('2026-12-17T00:00:00Z'), action: 'BUY', chainId: 'OLD', tag: 't', price: 90 },
            { time: Date.parse('2026-12-19T00:00:00Z'), action: 'BUY', chainId: 'N1', tag: 't', price: 105 },
        ];
        // Node 22+/26+ exposes navigator.locks; exercise sync fallback path until tests await async Web Lock catch-up
        const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true });
        let r1, r2;
        try {
            r1 = LS.syncLiveCatchUp('DayLater', missed);
            r2 = LS.syncLiveCatchUp('DayLater', missed);
        } finally {
            if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
            else delete globalThis.navigator;
        }
        assert.equal(r1.savedPaper, true);
        assert.equal(r1.applied, 1, 'first reopen must execute missed post-start signal once');
        assert.equal(r2.applied, 0, 'second reopen must NOT duplicate already-processed signal');
        assert.equal(executed.length, 1);
        LS.clearSession('DayLater');
        await Store.deleteConfig('paper_saved_cu');
    } finally {
        globalThis.TVIndicatorStrategyStore = prevStore;
        globalThis.TVIndicatorStrategyMath = prevM;
        globalThis.TVIndicatorStrategyRunner = prevR;
        globalThis.TVStrategyTesterMath = prevTM;
    }
});

test('TVBacktestAutoSync re-runs active Temp & Saved Backtests when cache grows and skips unchanged/deleted/Live', async () => {
    const Sync = require('../public/features/indicator_strategy/cache_autosync.js');
    const runs = [];
    const prevBC = globalThis.TVBarCache;
    const prevBr = globalThis.TVStrategyTesterBridge;
    const prevPT = globalThis.PaperTrading;
    const prevLS = globalThis.TVLiveSession;
    try {
        globalThis.TVBarCache = { listAllCaches: async () => [] };
        globalThis.TVStrategyTesterBridge = { runAllCachedForStrategy: async (name, o) => { runs.push({ name, ...o }); } };
        globalThis.PaperTrading = { getAccounts: () => [{ id: 'paper_temp_bt' }, { id: 'paper_saved_bt' }] };
        globalThis.TVLiveSession = { getSession: (n) => (n === 'Live One' ? { mode: 'live' } : null) };

        Sync.register('BT Temp', { accountId: 'paper_temp_bt', symbol: 'DERIV:BTCUSD', res: '1D', lastBarCount: 100, lastSpanEndMs: 1000 * 1000 });
        Sync.register('BT Saved', { accountId: 'paper_saved_bt', symbol: 'DERIV:XAUUSD', res: 'D', lastBarCount: 200, lastSpanEndMs: 2000 * 1000 });
        Sync.register('BT Deleted', { accountId: 'paper_gone', symbol: 'DERIV:BTCUSD', res: 'D', lastBarCount: 50, lastSpanEndMs: 500 * 1000 });
        Sync.register('Live One', { accountId: 'paper_temp_bt', symbol: 'DERIV:BTCUSD', res: 'D', lastBarCount: 10, lastSpanEndMs: 100 * 1000 });

        const list1 = [
            { symbol: 'BTCUSD', res: 'D', barCount: 105, spanEndSec: 1200 },
            { symbol: 'XAUUSD', res: 'D', barCount: 200, spanEndSec: 2000 },
        ];
        const r1 = await Sync.checkNow({ force: true, cacheList: list1 });
        assert.equal(r1.updated, 1, 'must re-run ONLY BT Temp whose cache grew');
        assert.equal(runs[0].name, 'BT Temp');
        assert.equal(Sync.getBinding('BT Deleted'), null, 'must prune deleted account binding');

        // Re-check same cache list — zero redundant re-runs!
        const r2 = await Sync.checkNow({ force: true, cacheList: list1 });
        assert.equal(r2.updated, 0);

        // Grow Saved Paper cache (spanEndSec advances)
        const r3 = await Sync.checkNow({ force: true, cacheList: [{ symbol: 'XAUUSD', res: 'D', barCount: 200, spanEndSec: 2500 }] });
        assert.equal(r3.updated, 1);
        assert.equal(runs[1].name, 'BT Saved');

        Sync.unregister('BT Temp'); Sync.unregister('BT Saved'); Sync.unregister('Live One');
    } finally {
        globalThis.TVBarCache = prevBC;
        globalThis.TVStrategyTesterBridge = prevBr;
        globalThis.PaperTrading = prevPT;
        globalThis.TVLiveSession = prevLS;
    }
});

test('tv_chart mode NEVER falls back to headless in live_session or cache_autosync', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const lsSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/live_session.js'), 'utf8');
    const caSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/cache_autosync.js'), 'utf8');
    assert.ok(!lsSrc.includes('buf?.chartSignals?.length ? buf.chartSignals : buf?.headlessSignals'), 'tv_chart must NEVER fall back to headlessSignals');
    assert.ok(!lsSrc.includes('br?.runAllCachedForStrategy') && !lsSrc.includes('buf?.headlessSignals'), 'Live/Replay sessions must NEVER invoke Headless or read headlessSignals');
    assert.ok(caSrc.includes("br.getSignalSource?.(entry.strategyName) === 'tv_chart'"), 'cache_autosync must skip tv_chart strategies cleanly');
});

test('All 8 edge cases: TF-aware cutoff, closed-only catch-up, monotonic watermark, multi-tab lock, sequential unmatched CLOSE, inputsHash, and status pills', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const Runner = require('../public/features/indicator_strategy/runner.js');
    const LS = require('../public/features/indicator_strategy/live_session.js');
    const Sync = require('../public/features/indicator_strategy/cache_autosync.js');
    const Store = require('../public/features/indicator_strategy/store.js');
    const ChainM = require('../public/features/indicator_strategy/chain_math.js');

    // #1 Timeframe-aware cutoff
    assert.equal(Runner.getLiveCutoffMs('1'), 300000);
    assert.equal(Runner.getLiveCutoffMs('5'), 450000);
    assert.equal(Runner.getLiveCutoffMs('60'), 5400000);
    assert.equal(Runner.getLiveCutoffMs('1D'), 129600000);

    // #5 Sequential unmatched CLOSE closes single open chain
    const sim = TM.simulateSignals('SeqMismatch', [
        { time: Date.parse('2025-01-01T00:00:00Z'), action: 'BUY', chainId: 'EMA1', tag: 'in', price: 100 },
        { time: Date.parse('2025-01-05T00:00:00Z'), action: 'CLOSE', chainId: 'EMA42', tag: 'out', price: 130 },
    ], { allowConcurrentChains: false, initialCapital: 100000, fixedLots: 1 });
    assert.equal(sim.closedChains.length, 1);
    assert.equal(sim.openChains.length, 0);
    assert.equal(sim.summary.netProfit, 30);

    // #6 inputsHash resets cache watermark on edit
    Sync.register('HashStrat', { accountId: 'paper_temp_h', symbol: 'BTCUSD', res: 'D', inputs: { 0: 3, 1: 30 }, lastBarCount: 500, lastSpanEndMs: 500000 });
    assert.equal(Sync.getBinding('HashStrat').lastBarCount, 500);
    Sync.register('HashStrat', { accountId: 'paper_temp_h', symbol: 'BTCUSD', res: 'D', inputs: { 0: 5, 1: 20 }, lastBarCount: 500, lastSpanEndMs: 500000 });
    assert.equal(Sync.getBinding('HashStrat').lastBarCount, 0, 'editing script inputs must reset lastBarCount');
    Sync.unregister('HashStrat');

    // #2 #3 #4 Closed-bars-only + monotonic O(1) watermark + multi-tab lock code present
    const lsSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/live_session.js'), 'utf8');
    assert.ok(lsSrc.includes('navigator.locks') && lsSrc.includes('lastProcessedTimeMs') && lsSrc.includes('s.closed !== false'));
    const executed = [];
    const prevStore = globalThis.TVIndicatorStrategyStore;
    const prevM = globalThis.TVIndicatorStrategyMath;
    const prevR = globalThis.TVIndicatorStrategyRunner;
    const prevTM = globalThis.TVStrategyTesterMath;
    try {
        globalThis.TVIndicatorStrategyStore = Store;
        globalThis.TVIndicatorStrategyMath = ChainM;
        globalThis.TVStrategyTesterMath = TM;
        globalThis.TVIndicatorStrategyRunner = {
            syncRuntimeFromPaper: () => ({ state: {} }),
            executeIntents: (_a, _c, _s, _p, intents) => { executed.push(...intents); return [1]; },
        };
        await Store.saveConfig('paper_saved_wm', { indicatorName: 'WM', enabled: true, runMode: 'live', strategyOnlyLock: true });
        LS.startSession('WM', 'live', Date.parse('2026-12-01T00:00:00Z'), { drawMarker: false, accountId: 'paper_saved_wm', symbol: 'BTCUSD', res: 'D' });
        const t1 = Date.parse('2026-12-10T00:00:00Z');
        const t2 = Date.parse('2026-12-11T00:00:00Z');
        const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true });
        let r1, r2;
        try {
            r1 = LS.syncLiveCatchUp('WM', [
                { time: t1, action: 'BUY', chainId: 'A', tag: 't', price: 100, closed: true },
                { time: t2, action: 'SELL', chainId: 'B', tag: 't', price: 102, closed: false }, // forming bar ignored!
            ]);
            assert.equal(r1.applied, 1, 'forming bar (closed: false) must be skipped');
            assert.equal(LS.getSession('WM').lastProcessedTimeMs, t1);
            r2 = LS.syncLiveCatchUp('WM', [
                { time: t1, action: 'BUY', chainId: 'A', tag: 't', price: 100, closed: true },
            ]);
        } finally {
            if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
            else delete globalThis.navigator;
        }
        assert.equal(r2.applied, 0, 'watermark must prevent replay');
        LS.clearSession('WM');
        await Store.deleteConfig('paper_saved_wm');
    } finally {
        globalThis.TVIndicatorStrategyStore = prevStore;
        globalThis.TVIndicatorStrategyMath = prevM;
        globalThis.TVIndicatorStrategyRunner = prevR;
        globalThis.TVStrategyTesterMath = prevTM;
    }

    // #7 #8 Status bar warning pills in strategy_panel_ui.js
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(spuiSrc.includes('Study hidden') && spuiSrc.includes('tv-pst-jump-bound'), 'must render clear #7 and #8 warning pills');
});

test('paper_strategy_tabs uses capture-phase delegation before broker_panel detaches clicked subtab and strategy_settings never renders blank Locked label', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(/addEventListener\('pointerdown',[\s\S]*?,\s*true\);/.test(pstSrc), 'pointerdown listener must use capture phase');
    assert.ok(/addEventListener\('click',[\s\S]*?,\s*true\);/.test(pstSrc), 'click listener must use capture phase');
    assert.ok(pstSrc.includes('.tv-bp-paper-inspect-acc'), 'inspect-account buttons must also dismiss strategy pane');
    assert.ok(pstSrc.includes("bpBody.style.display === 'none'"), 'must self-heal hidden native body when _activeSub is empty');
    const ssSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    assert.ok(ssSrc.includes('cfgNow?.boundSymbol') && ssSrc.includes("lockShort ? `\\u{1F512} ${esc(lockShort)}` : '\\u{1F512} Locked'"), 'Locked button must fall back cleanly without trailing colon');
});
