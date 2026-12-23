import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Object, Promise,
        setTimeout, clearTimeout, addEventListener: () => {}, ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

function makeFakeChart(firstSec, lastSec, size = 38752, sym = 'DERIV:XAUUSD', res = '5') {
    let resets = 0;
    const f = firstSec, l = lastSec;
    const state = { firstSec: f, lastSec: l, size, resets: () => resets };
    const chart = {
        symbol: () => sym,
        resolution: () => res,
        resetData: () => { resets++; },
        setVisibleRange: () => {},
        _chartWidget: {
            model: () => ({
                mainSeries: () => ({
                    bars: () => ({
                        first: () => ({ value: [state.firstSec] }),
                        last: () => ({ value: [state.lastSec] }),
                        size: () => state.size,
                    }),
                }),
            }),
        },
        _setBars: (a, b, s) => { state.firstSec = a; state.lastSec = b; state.size = s; },
        _resets: () => resets,
    };
    return chart;
}

test('TVHistJumpWindow plans enter/switch/exit transitions around 40K bar boundary accurately', () => {
    const H = loadMod('public/features/hist_jump_window.js', {
        BarLimitManager: {
            getLimit: () => 40000,
            _limitReached: { MT5_1_XAUUSD_5: true },
            _barCounts: { MT5_1_XAUUSD_5: 40000 },
        },
    });
    const hwApi = H.TVHistJumpWindow;
    const tJun1 = 1780308900;
    const tDec23 = 1797998400;
    const tJan30 = 1769711400;
    const tMar15 = 1773532800;
    const chart = makeFakeChart(tJun1, tDec23, 38752);

    // Inside loaded range: no jump window needed
    assert.equal(hwApi.planTransition(chart, tJun1 + 86400 * 30, 300, '5', tDec23), 'none');
    // Jan 30 is before Jun 1 on a 40K-capped chart -> must enter jump window
    assert.equal(hwApi.planTransition(chart, tJan30, 300, '5', tDec23), 'enter');

    // Already inside Jan 30 window: stepping nearby needs no switch
    H._tvHistJumpWindow = { active: true, symClean: 'XAUUSD', res: '5' };
    chart._setBars(tJan30 - 5 * 86400, tJan30 + 5 * 86400, 2800);
    assert.equal(hwApi.planTransition(chart, tJan30 + 3600, 300, '5', tDec23), 'none');
    // Stepping to Mar 15 (still far from Dec 23) switches window cleanly
    assert.equal(hwApi.planTransition(chart, tMar15, 300, '5', tDec23), 'switch');
    // Stepping back to Dec 22 exits cleanly to Live
    assert.equal(hwApi.planTransition(chart, tDec23 - 86400, 300, '5', tDec23), 'exit_to_live');
});

test('TVHistJumpWindow activates isolated Jan 30 window from MT5 bridge and clears back to Live', async () => {
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const tJan30 = 1769711400;
    const tJun1 = 1780308900;
    const tDec23 = 1797998400;
    const chart = makeFakeChart(tJun1, tDec23, 38752);
    const mt5Bars = [
        { time: (tJan30 - 86400) * 1000, open: 5310, high: 5320, low: 5300, close: 5315, volume: 100 },
        { time: tJan30 * 1000, open: 5330, high: 5355, low: 5325, close: 5350, volume: 200 },
        { time: (tJan30 + 86400) * 1000, open: 5340, high: 5345, low: 5290, close: 5300, volume: 150 },
    ];
    const sb = loadMod('public/features/hist_jump_window.js', {
        TVChartPlotGuard: G,
        MT5API: {
            resolveAccountForExchange: () => ({ id: 'acc1', server: 'Deriv-Demo' }),
            fetchBars: async () => {
                setTimeout(() => chart._setBars(tJan30 - 86400, tJan30 + 86400, 3), 10);
                return mt5Bars;
            },
        },
    });
    const api = sb.TVHistJumpWindow;
    const res = await api.activate(chart, {
        targetSym: 'DERIV:XAUUSD', brokerKey: 'paper', resStr: '5', resSec: 300,
        focusSec: tJan30, prevSymbol: 'DERIV:XAUUSD', prevVisibleRange: { from: tDec23 - 86400, to: tDec23 },
    });
    assert.equal(res.ok, true);
    assert.equal(res.barsCount, 3);
    assert.equal(api.isSymbolActive({ name: 'DERIV:XAUUSD' }), true);
    assert.equal(api.isMatch({ name: 'DERIV:XAUUSD' }, '5'), true);
    assert.equal(api.isMatch({ name: 'DERIV:XAUUSD' }, '1'), true); // intraday_multipliers: ['1']
    assert.equal(api.isMatch({ name: 'DERIV:XAUUSD' }, '15'), false);
    assert.equal(api.isMatch({ name: 'DERIV:XAUUSD' }, 'D'), false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(chart._resets(), 1);
    assert.equal(api.getSavedOrigin().prevVisibleRange.to, tDec23);

    // Switching to another historical date preserves original live origin
    await api.activate(chart, {
        targetSym: 'DERIV:XAUUSD', brokerKey: 'paper', resStr: '5', resSec: 300,
        focusSec: tJan30, prevSymbol: 'OTHER', prevVisibleRange: { from: 1, to: 2 },
    });
    assert.equal(api.getSavedOrigin().prevSymbol, 'DERIV:XAUUSD');

    // Clearing restores cleanly
    assert.equal(api.clear(chart), true);
    assert.equal(api.isSymbolActive({ name: 'DERIV:XAUUSD' }), false);
    assert.equal(sb._tvHistJumpWindow, null);
});

test('TVHistJumpWindow ignores Paper snap.targetAccount and passes skipPersist to MT5API.fetchBars', async () => {
    const calls = [];
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const tJan30 = 1769711400;
    const sb = loadMod('public/features/hist_jump_window.js', {
        TVChartPlotGuard: G,
        MT5API: {
            resolveAccountForExchange: (ex) => (ex === 'DERIV' ? { id: 'mt5_deriv_1', server: 'Deriv-Demo' } : null),
            getActiveAccount: () => ({ id: 'mt5_other', server: 'Other' }),
            fetchBars: async (_sym, _res, _f, _t, _lim, accId, opts) => {
                calls.push({ accId, skipPersist: Boolean(opts?.skipPersist) });
                return [{ time: tJan30 * 1000, open: 5330, high: 5355, low: 5325, close: 5350, volume: 100 }];
            },
        },
    });
    const bars = await sb.TVHistJumpWindow.fetchWindowBars({
        targetSym: 'DERIV:XAUUSD', brokerKey: 'fyers', resStr: '5', resSec: 300,
        focusSec: tJan30, fromSec: tJan30 - 86400, toSec: tJan30 + 86400,
        snap: { brokerKey: 'paper', targetAccount: { id: 'paper_temp_1' } },
    });
    assert.equal(bars.length, 1);
    assert.deepEqual(calls, [{ accId: 'mt5_deriv_1', skipPersist: true }]);
});

test('stream_loader & runner prefer full 1m cache over tiny partial 5m slice (1,886b)', async () => {
    const t2011 = Date.UTC(2011, 0, 2);
    const t2026 = Date.UTC(2026, 11, 23);
    const caches = [
        { broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '5', barCount: 1886, earliestMs: Date.UTC(2026, 0, 25), latestMs: Date.UTC(2026, 1, 3) },
        { broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '1', barCount: 5560000, earliestMs: t2011, latestMs: t2026 },
    ];
    const SL = loadMod('public/features/indicator_strategy/stream_loader.js').TVStrategyStreamLoader;
    const picked = SL.pickBestCacheMeta(caches, 'DERIV:XAUUSD', '5', 'MT5@DERIV-DEMO');
    assert.equal(picked?.res, '1');

    // When 5m cache covers the full span too, still pick exact 5m (5x faster)
    const fullBoth = [
        { broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '5', barCount: 1115583, earliestMs: t2011, latestMs: t2026 },
        caches[1],
    ];
    assert.equal(SL.pickBestCacheMeta(fullBoth, 'DERIV:XAUUSD', '5', 'MT5@DERIV-DEMO')?.res, '5');

    // Verify runner.loadCachedBarsForBacktest also selects '1' over partial 1,886b '5'
    let readRes = '';
    const R = loadMod('public/features/indicator_strategy/runner.js', {
        TVStrategyStreamLoader: SL,
        TVBarCache: {
            listAllCaches: async () => caches,
            readBars: async (_b, _s, res) => { readRes = res; return { bars: [] }; },
        },
    }).TVIndicatorStrategyRunner;
    await R.loadCachedBarsForBacktest('DERIV:XAUUSD', '5', { broker: 'MT5@DERIV-DEMO', lookbackDays: 'all' });
    assert.equal(readRes, '1');
});

test('TVHistJumpWindow re-enables price scale autoScale on activate & clear and broker_panel filters full temp history', async () => {
    const autoCalls = [];
    const events = [];
    const G = loadMod('public/features/chart_plot_guard.js').TVChartPlotGuard;
    const tJan30 = 1769711400;
    const chart = makeFakeChart(1780308900, 1797998400, 38752);
    const sb = loadMod('public/features/hist_jump_window.js', {
        TVChartPlotGuard: G,
        TVChartBridge: { getMainPriceScaleApi: () => ({ psApi: { isLocked: () => false, setAutoScale: (v) => autoCalls.push(v) } }) },
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        dispatchEvent: (ev) => events.push(ev),
        MT5API: {
            resolveAccountForExchange: () => ({ id: 'mt5_1', server: 'Deriv-Demo' }),
            fetchBars: async () => {
                setTimeout(() => chart._setBars(tJan30 - 86400, tJan30 + 86400, 3), 10);
                return [{ time: tJan30 * 1000, open: 5330, high: 5355, low: 5325, close: 5350, volume: 100 }];
            },
        },
    });
    const res = await sb.TVHistJumpWindow.activate(chart, { targetSym: 'DERIV:XAUUSD', brokerKey: 'paper', resStr: '5', resSec: 300, focusSec: tJan30 });
    assert.equal(res.ok, true);
    assert.ok(autoCalls.includes(true));
    assert.ok(events.some((e) => e.type === 'tv_strategy_chart_ctx_changed' && e.detail?.reason === 'hist_jump'));
    sb.TVHistJumpWindow.clear(chart);
    assert.ok(events.some((e) => e.type === 'tv_strategy_chart_ctx_changed' && e.detail?.reason === 'hist_jump_exit'));

    const bpSrc = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(bpSrc.includes("const isTempHistFull = (this.subTabs.paper === 'pnl' || (this.subTabs.paper === 'history' && hasHistFilter))"));
    assert.ok(bpSrc.includes('const pagerHtml = (maxPg > 0 && !isFilteredTemp)'));
    assert.ok(bpSrc.includes("this.setPg('hist', { page: 1 });"));
    assert.ok(!bpSrc.includes("const isIndianSym = brokerKey === 'fyers' || rawFull.includes(':')"), 'MT5 colon symbols (DERIV:XAUUSD) must not be routed to FYERS');
});

test('mt5_wrap honors skipPersist and datafeed isolates hist jump window', () => {
    const wrapSrc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache/mt5_wrap.js'), 'utf8');
    assert.ok(wrapSrc.includes('opts && opts.skipPersist'));
    const src = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    assert.ok(src.includes('window.TVHistJumpWindow?.isSymbolActive?.(s)'));
    assert.ok(src.includes('window.TVHistJumpWindow?.isMatch?.(symbolInfo, resolution)'));
    assert.ok(src.includes('if (!firstDataRequest && !_rByp && !_hj && window.BarLimitManager)'));
    assert.ok(src.includes('const isTailNeeded = !_hj && (firstDataRequest || (rawTo > actualLatestPqSec));'));
});
