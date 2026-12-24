import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CC = require('../public/features/indicator_strategy/chain_compare.js');
const CR = require('../public/features/indicator_strategy/tv_chunk_recorder.js');

test('compareChains matches daily bars across UTC trading date and ignores shifted TV chainId numbering', () => {
    const tvChains = [
        {
            chainNumber: 1, chainId: 'EMA1', direction: 'LONG', status: 'CLOSED',
            startTime: Date.parse('2026-01-10T23:05:00Z'), endTime: Date.parse('2026-01-20T23:05:00Z'),
            avgEntryPrice: 100, entries: [{ price: 100 }], exits: [{ price: 120 }], netPnL: 20, returnPct: 20,
        },
        {
            chainNumber: 2, chainId: 'EMA2', direction: 'SHORT', status: 'CLOSED',
            startTime: Date.parse('2026-02-01T23:05:00Z'), endTime: Date.parse('2026-02-05T23:05:00Z'),
            avgEntryPrice: 150, entries: [{ price: 150 }], exits: [{ price: 140 }], netPnL: 10, returnPct: 6.67,
        },
        {
            chainNumber: 3, chainId: 'EMA3', direction: 'LONG', status: 'OPEN',
            startTime: Date.parse('2026-03-01T23:05:00Z'), avgEntryPrice: 110, entries: [{ price: 110 }], exits: [], unrealizedPnL: 5, unrealizedReturnPct: 4.5,
        },
    ];
    const hlChains = [
        {
            chainNumber: 42, chainId: 'EMA42', direction: 'LONG', status: 'CLOSED',
            startTime: Date.parse('2026-01-10T00:00:00Z'), endTime: Date.parse('2026-01-20T00:00:00Z'),
            avgEntryPrice: 100, entries: [{ price: 100 }], exits: [{ price: 120 }], netPnL: 20, returnPct: 20,
        },
        {
            chainNumber: 43, chainId: 'EMA43', direction: 'SHORT', status: 'CLOSED',
            startTime: Date.parse('2026-02-01T00:00:00Z'), endTime: Date.parse('2026-02-05T00:00:00Z'),
            avgEntryPrice: 150, entries: [{ price: 150 }], exits: [{ price: 145 }], netPnL: 5, returnPct: 3.33,
        },
        {
            chainNumber: 44, chainId: 'EMA44', direction: 'SHORT', status: 'CLOSED',
            startTime: Date.parse('2026-04-01T00:00:00Z'), endTime: Date.parse('2026-04-02T00:00:00Z'),
            avgEntryPrice: 130, entries: [{ price: 130 }], exits: [{ price: 128 }], netPnL: 2, returnPct: 1.54,
        },
    ];
    const cmp = CC.compareChains(tvChains, hlChains, { resolution: '1D' });
    assert.equal(cmp.summary.exact, 1);
    assert.equal(cmp.summary.drift, 1);
    assert.equal(cmp.summary.tvOnly, 1);
    assert.equal(cmp.summary.hlOnly, 1);
    assert.equal(cmp.summary.tvNetPnL, 35);
    assert.equal(cmp.summary.hlNetPnL, 27);
    assert.equal(cmp.summary.pnlDelta, 8);
    const driftRow = cmp.rows.find((r) => r.status === 'DRIFT');
    assert.ok(driftRow.diffs.exitPx && driftRow.diffs.pnl);
    assert.equal(driftRow.diffs.pnlDelta, 5);
});

test('estimateWarmupBars detects script inputs with safety margin', () => {
    const ema200 = 'const m = { inputs: [{ id: "f", type: "integer", defval: 3 }, { id: "s", type: "integer", defval: 200 }] };';
    assert.equal(CR.estimateWarmupBars(ema200), 250);
    assert.equal(CR.estimateWarmupBars(ema200, { 1: 400 }), 450);
    const ema10 = 'const m = { inputs: [{ id: "f", type: "integer", defval: 10 }] };';
    assert.equal(CR.estimateWarmupBars(ema10), 60);
    assert.equal(CR.estimateWarmupBars('no inputs here'), 250);
});

test('buildChunkPlan slices 10k-bar chunks with warmup overlap and supports incremental resume', () => {
    const bars = Array.from({ length: 25000 }, (_, i) => ({ time: 1700000000000 + i * 60000, close: 100 + i }));
    const plan = CR.buildChunkPlan(bars, { chunkBars: 10000, warmupBars: 200 });
    assert.equal(plan.length, 3);
    assert.equal(plan[0].warmupStartIdx, 0);
    assert.equal(plan[0].warmupCount, 0);
    assert.equal(plan[0].barCount, 10000);
    assert.equal(plan[1].warmupStartIdx, 9800);
    assert.equal(plan[1].chunkStartIdx, 10000);
    assert.equal(plan[1].warmupCount, 200);
    assert.equal(plan[1].barCount, 10000);
    assert.equal(plan[2].warmupStartIdx, 19800);
    assert.equal(plan[2].barCount, 5000);

    // Incremental resume after bar 19999 → ONLY chunk 2 (5000 new bars + 200 warmup)
    const inc = CR.buildChunkPlan(bars, { chunkBars: 10000, warmupBars: 200, resumeAfterMs: bars[19999].time });
    assert.equal(inc.length, 1);
    assert.equal(inc[0].warmupStartIdx, 19800);
    assert.equal(inc[0].chunkStartIdx, 20000);
    assert.equal(inc[0].barCount, 5000);

    // Already sealed through end → empty plan
    assert.deepEqual(CR.buildChunkPlan(bars, { resumeAfterMs: bars[24999].time }), []);
});

test('mergeChunkSignals discards warmup-prefix signals and preserves immutable existing records', () => {
    const existing = [{ time: 1000, action: 'BUY', price: 50, tag: 'e1' }];
    const chunkSigs = [
        { time: 900, action: 'SELL', price: 49, tag: 'warm' },   // inside warmup prefix -> dropped!
        { time: 1000, action: 'BUY', price: 999, tag: 'e1' },    // duplicate of sealed record -> preserved original price 50!
        { time: 2000, action: 'CLOSE', price: 60, tag: 'x1' },   // inside chunk -> added!
        { time: 3500, action: 'BUY', price: 61, tag: 'future' }, // past chunk end -> dropped!
    ];
    const merged = CR.mergeChunkSignals(existing, chunkSigs, 1000, 3000);
    assert.equal(merged.added, 1);
    assert.equal(merged.droppedWarmup, 2);
    assert.equal(merged.signals.length, 2);
    assert.equal(merged.signals[0].price, 50, 'immutable sealed signal must not be overwritten');
    assert.equal(merged.signals[1].time, 2000);
});

test('datafeed, tester_bridge, and paper_strategy_tabs wire TVChunkRecorder, TVChainCompare, and clear inline native active style', () => {
    const dfSrc = fs.readFileSync(path.resolve('public/datafeed.js'), 'utf8');
    const brSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(dfSrc.includes('window.TVChunkRecorder') && dfSrc.includes('serveGetBars'), 'datafeed must serve active chunk slice');
    assert.ok(brSrc.includes('TVChunkRecorder?.onChartSignal?.'), 'tester_bridge must forward chart signals to chunk recorder');
    assert.ok(pstSrc.includes('TVChainCompare?.renderSideBySide') && pstSrc.includes('data-pst-act="rec-tv"'), 'Chains tab must expose Compare TV vs HL and Record TV Chunks');
    assert.ok(pstSrc.includes('data-pst-orig-style'), 'must clear and restore inline native active tab style so History(0) does not stay dark next to Chains');
});

test('TVBacktestAutoSync refuses registration and skips persisted entries when signalSource is tv_chart', async () => {
    const AS = require('../public/features/indicator_strategy/cache_autosync.js');
    const launcherSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/launcher.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(launcherSrc.includes("if (srcVal === 'tv_chart') {\n                    root.TVBacktestAutoSync?.unregister?.(stratName);") || launcherSrc.includes("if (chosenSource === 'tv_chart') {\n                    root.TVBacktestAutoSync?.unregister?.(stratName);"), 'launcher must unregister AutoSync on tv_chart');
    assert.ok(pstSrc.includes("if (nextSrc === 'tv_chart') root.TVBacktestAutoSync?.unregister?.(stratName);"), 'toggling Source to tv_chart must unregister AutoSync');

    const prevBr = globalThis.TVStrategyTesterBridge;
    const prevBc = globalThis.TVBarCache;
    let ranHeadless = 0;
    try {
        globalThis.TVStrategyTesterBridge = {
            getSignalSource: () => 'tv_chart',
            runAllCachedForStrategy: async () => { ranHeadless++; },
        };
        globalThis.TVBarCache = { listAllCaches: async () => [{ symbol: 'BTCUSD', res: '1', barCount: 5000000, spanEndSec: 1800000000 }] };
        assert.equal(AS.register('TV Only Test', { accountId: 'paper_temp_x', symbol: 'BTCUSD', res: '1', signalSource: 'tv_chart' }), null);
        assert.equal(AS.getBinding('TV Only Test'), null);
        const res = await AS.checkNow({ force: true });
        assert.equal(res.updated, 0);
        assert.equal(ranHeadless, 0);
    } finally {
        globalThis.TVStrategyTesterBridge = prevBr;
        globalThis.TVBarCache = prevBc;
    }
});

test('signalSource persists across reloads and paper_strategy_tabs prevents toggle tab twitching', () => {
    const brSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    const ssSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    assert.ok(brSrc.includes("const SRC_KEY = 'tv_strat_signal_source_v1';"), 'must persist signalSource across reloads');
    assert.ok(brSrc.includes('getSignalSource(buf.name) !== \'tv_chart\') runAllCachedForStrategy'), 'target-change auto-run must respect tv_chart');
    assert.ok(ssSrc.includes("bridge.getSignalSource?.(name) !== 'tv_chart'"), 'Apply & Re-run must not run headless in tv_chart mode');
    assert.ok(pstSrc.includes('function syncActiveTabHighlight(') && pstSrc.includes('function scheduleRenderPane('), 'must preserve active tab highlight across subbar re-renders and debounce strategy_performance_updated');
    assert.ok(pstSrc.includes("if (nextSrc === (br.getSignalSource?.(stratName) || 'headless')) return;"), 'clicking already-active Source button must be a no-op');
});

test('headless_pine createStreamEvaluator matches runScriptOnBarsAsync across chunk boundaries and auto_heal stage1/2 log as warn', async () => {
    const HP = require('../public/features/indicator_strategy/headless_pine.js');
    const code = `({ name: 'StreamEMA', metainfo: { inputs: [{ id: 'n', type: 'integer', defval: 5 }] }, constructor: function () {
        this.init = function () {};
        this.main = function (ctx, inp) { this._e = PineJS.Std.ema(PineJS.Std.close(ctx), inp(0), ctx); return [this._e]; };
        this.signals = function (bar, ctx) {
            if (!Number.isFinite(this._e)) return null;
            if (bar.close > this._e && !this._on) { this._on = true; return { action: 'BUY', chainId: 'S1', price: bar.close, tag: 'up' }; }
            if (bar.close < this._e && this._on) { this._on = false; return { action: 'CLOSE', chainId: 'S1', price: bar.close, tag: 'dn' }; }
            return null;
        };
    }})`;
    const bars = Array.from({ length: 120 }, (_, i) => ({
        time: 1700000000000 + i * 60000,
        open: 100 + Math.sin(i / 4) * 5,
        high: 101 + Math.sin(i / 4) * 5,
        low: 99 + Math.sin(i / 4) * 5,
        close: 100 + Math.sin(i / 4) * 5,
        volume: 10,
    }));
    const full = await HP.runScriptOnBarsAsync('StreamEMA', bars, { code, symbol: 'BTCUSD' });
    const ev = HP.createStreamEvaluator('StreamEMA', { code, symbol: 'BTCUSD', ringCap: 32 });
    assert.ok(ev.ok);
    await ev.feedChunk(bars.slice(0, 40));
    await ev.feedChunk(bars.slice(35, 85)); // deliberate overlap must be deduped cleanly!
    await ev.feedChunk(bars.slice(80));
    const streamed = ev.finish();
    assert.equal(streamed.barsCount, full.barsCount);
    assert.deepEqual(
        streamed.signals.map((s) => `${s.time}|${s.action}|${s.price.toFixed(4)}`),
        full.signals.map((s) => `${s.time}|${s.action}|${s.price.toFixed(4)}`),
    );

    const frmSrc = fs.readFileSync(path.resolve('public/features/flight_recorder_modal.js'), 'utf8');
    assert.ok(frmSrc.includes("level: 'warn', type: 'auto_heal_stage1'"), 'Stage-1 hygiene must log as warn, not error');
    assert.ok(frmSrc.includes("level: 'warn', type: 'auto_heal_stage2'"), 'Stage-2 purge must log as warn, not error');
    assert.ok(frmSrc.includes("{ type: 'auto_heal_stage3_reload'"), 'Stage-3 circuit breaker stays error');
});

test('indicator_strategy index buffers early study signals and paper_strategy_tabs auto-rescans empty TV Chart Only studies', () => {
    const idxSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/index.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    assert.ok(idxSrc.includes('queueEarlySignals') && idxSrc.includes('flushEarlySignals') && idxSrc.includes('rescanPlottedTvChartIfEmpty'), 'index.js must queue/flush early boot signals and rescan empty plotted tv_chart studies');
    assert.ok(pstSrc.includes('triggerChartSignalRescan') && pstSrc.includes('data-pst-act="grab-tv"'), 'paper_strategy_tabs must expose and auto-trigger Grab Chart Signals when switching to tv_chart with 0 captured signals');
});

test('TVTradeMarkNav converts chains to jumpChartToTrade items, matches History orders, and wires Prev/Next navigation', () => {
    const TMN = require('../public/features/indicator_strategy/trade_mark_nav.js');
    const chain = {
        chainNumber: 5, chainId: 'EMA5', direction: 'SHORT', status: 'CLOSED',
        startTime: 1700000000000, endTime: 1700003600000, avgEntryPrice: 46800,
        entries: [{ time: 1700000000000, price: 46800, qty: 0.01 }],
        exits: [{ time: 1700003600000, price: 46750, qty: 0.01 }],
        totalEntryQty: 0.01, netPnL: 0.5,
    };
    const item = TMN.chainToTradeItem(chain, 'DERIV:BTCUSD', 'EMA Test');
    assert.equal(item.kind, 'trade');
    assert.equal(item.type, 'SELL');
    assert.equal(item.side, 'SELL');
    assert.equal(item.action, 'SELL');
    assert.equal(item.direction, 'SHORT');
    assert.equal(item.open_price, 46800);
    assert.equal(item.close_price, 46750);
    assert.equal(item.profit, 0.5);
    assert.equal(item.openTime, 1700000000000);
    assert.equal(item.closeTime, 1700003600000);
    assert.equal(item._fromChain, chain);
    assert.equal(typeof TMN.loadOlderChartChains, 'function');
    assert.equal(typeof TMN.jumpToChainIndex, 'function');

    const openItem = TMN.chainToTradeItem({ chainNumber: 10, chainId: 'EMA10', direction: 'LONG', status: 'OPEN', startTime: 1700000000000, avgEntryPrice: 47010.429, entries: [{ time: 1700000000000, price: 47010.429, qty: 0.01 }], exits: [], totalEntryQty: 0.01, unrealizedPnL: 2.4 }, 'DERIV:BTCUSD', 'EMA Test');
    assert.equal(openItem.type, 'BUY');
    assert.equal(openItem.closeTime, 0, 'OPEN chain must not emit a fake exit marker at entry time');
    assert.equal(openItem.close_price, 0);
    const tmnSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/trade_mark_nav.js'), 'utf8');
    assert.ok(tmnSrc.includes('syncLatestChains()') && tmnSrc.includes('⏮ #1') && tmnSrc.includes('◀ Older') && tmnSrc.includes('Newer ▶') && tmnSrc.includes('#${nav.total} ⏭'), 'must auto-sync newly loaded chains and use unified chronological Oldest #1 <-> Newest #N controls');
    assert.ok(tmnSrc.includes("window.addEventListener('strategy_performance_updated'"), 'must live-refresh HUD counter and re-enable Last when older chains arrive');
    const pstCheck = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    const ccCheck = fs.readFileSync(path.resolve('public/features/indicator_strategy/chain_compare.js'), 'utf8');
    assert.ok(pstCheck.includes('compareOnly: true') && ccCheck.includes('data-cc-run-hl') && ccCheck.includes('data-cc-ovl'), 'Compare TV vs HL must expose Run HL Snapshot (compareOnly) and Overlap window toggle');

    const rows = [
        { symbol: 'BTCUSD', openTime: 100, closeTime: 200, ticket: 'T1' },
        { symbol: 'BTCUSD', openTime: 300, closeTime: 400, ticket: 'T2' },
    ];
    assert.equal(TMN.matchTradeIndex(rows, { symbol: 'BTCUSD', openTime: 300, closeTime: 400, ticket: 'T2' }), 1);

    const bpSrc = fs.readFileSync(path.resolve('public/features/broker_panel.js'), 'utf8');
    const pstSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/paper_strategy_tabs.js'), 'utf8');
    const ccSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/chain_compare.js'), 'utf8');
    assert.equal((bpSrc.match(/TVTradeMarkNav\?\.attach\?\./g) || []).length, 1, 'broker_panel must attach TVTradeMarkNav once inside _showHistoryHighlightOverlay');
    const ctvSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/chains_table_view.js'), 'utf8');
    assert.ok(ctvSrc.includes('data-pst-chart-idx') && pstSrc.includes('openChainOnChart'), 'Chains Single table must include Chart button');
    assert.ok(ccSrc.includes('data-cc-chart'), 'Chains Compare table must include Chart button');
});
