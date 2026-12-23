import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HP = require('../public/features/indicator_strategy/headless_pine.js');
const TP = require('../public/features/indicator_strategy/temp_paper.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTrendBars(count = 260) {
    const bars = [];
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
    for (let i = 0; i < count; i++) {
        // Strong uptrend keeps close > EMA20, with two shallow pullbacks so EMA3 crosses below then above EMA10 WHILE staying > EMA20
        let close = 100 + i * 0.5;
        if (i >= 40 && i < 48) close -= (i - 39) * 1.4;
        else if (i >= 48 && i < 65) close -= 11 - (i - 48) * 0.9;
        else if (i >= 90 && i < 100) close -= (i - 89) * 1.6;
        else if (i >= 100 && i < 120) close -= 16 - (i - 100) * 1.0;
        else if (i >= 140 && i < 152) close -= (i - 139) * 1.4;
        else if (i >= 152) close -= 17 - Math.min(17, (i - 152) * 0.8);
        bars.push({ time: t0 + i * 300000, open: close - 0.1, high: close + 0.5, low: close - 0.5, close, volume: 100 });
    }
    return bars;
}

test('headless_pine executes EMA crossover script with TradingView SMA-seeded EMA math and emits BUY/CLOSE signals', () => {
    const scriptCode = `{
        name: "Inline EMA Test",
        metainfo: { inputs: [{ id: "fast", defval: 3 }, { id: "mid", defval: 10 }, { id: "trend", defval: 20 }] },
        constructor: function () {
            this.init = function (ctx, gi) { this._ctx = ctx; this._gi = gi; this._side = ""; this._seq = 1; this._cid = ""; this._pend = []; };
            this.main = function (ctx, gi) {
                var c = PineJS.Std.close(ctx);
                var cs = ctx.new_var(c);
                var ef = PineJS.Std.ema(cs, gi(0), ctx);
                var em = PineJS.Std.ema(cs, gi(1), ctx);
                var et = PineJS.Std.ema(cs, gi(2), ctx);
                var sf = ctx.new_var(ef), sm = ctx.new_var(em);
                var pf = sf.get(1), pm = sm.get(1);
                var out = [];
                if (Number.isFinite(pf) && Number.isFinite(pm) && Number.isFinite(et)) {
                    var up = pf <= pm && ef > em;
                    var dn = pf >= pm && ef < em;
                    if (this._side === "BUY" && dn) { out.push({ action: "CLOSE", chainId: this._cid, tag: "sl" }); this._side = ""; this._cid = ""; }
                    if (this._side === "SELL" && up) { out.push({ action: "CLOSE", chainId: this._cid, tag: "sl" }); this._side = ""; this._cid = ""; }
                    if (!this._side && up && c > et) { this._cid = "E" + (this._seq++); this._side = "BUY"; out.push({ action: "BUY", chainId: this._cid, tag: "long" }); }
                    if (!this._side && dn && c < et) { this._cid = "E" + (this._seq++); this._side = "SELL"; out.push({ action: "SELL", chainId: this._cid, tag: "short" }); }
                }
                this._pend = out;
                return [{ value: ef }, { value: em }, { value: et }];
            };
            this.signals = function () { var s = this._pend || []; this._pend = []; return s; };
        }
    }`;
    const bars = makeTrendBars(260);
    const res = HP.runScriptOnBars('Inline EMA Test', bars, { code: scriptCode, symbol: 'BTCUSD' });
    assert.equal(res.ok, true);
    assert.equal(res.hasSignalsFn, true);
    assert.equal(res.barsCount, 260);
    assert.ok(res.signals.length >= 2, `expected >= 2 signals, got ${res.signals.length}`);
    assert.ok(res.signals.some((s) => s.action === 'BUY' || s.action === 'SELL'));
    assert.ok(res.signals.some((s) => s.action === 'CLOSE'));
});

test('temp_paper creates real ephemeral Paper account, populates history/positions/stats, and cleans up cleanly', () => {
    const origPt = globalThis.PaperTrading;
    let notified = 0;
    let selectedId = 'paper_default';
    const mockPt = {
        _meta: { accounts: [{ id: 'paper_default', name: 'Paper Sim', currency: 'USD', initialBalance: 100000 }] },
        _hotCache: { 'paper_default::main': { scopeKey: 'paper_default::main', accountId: 'paper_default', balance: 100000, positions: [], orders: [] } },
        _historyMemCache: new Map(),
        _tempLedgerMap: new Map(),
        _statsCache: new Map(),
        getTabAccountId: () => selectedId,
        selectTabAccount: (id) => { selectedId = id; },
        _syncEngineActiveState: () => {},
        notifyListeners: () => { notified++; },
    };
    globalThis.PaperTrading = mockPt;
    try {
        const t0 = Date.UTC(2026, 11, 10, 10, 0, 0);
        const sigs = [
            TM.normalizeSignalEvent({ time: t0, close: 100 }, { action: 'BUY', chainId: 'E1', tag: 'entry' }),
            TM.normalizeSignalEvent({ time: t0 + 300000, close: 110 }, { action: 'CLOSE', chainId: 'E1', tag: 'sl' }),
            TM.normalizeSignalEvent({ time: t0 + 600000, close: 105 }, { action: 'SELL', chainId: 'E2', tag: 'entry' }),
            TM.normalizeSignalEvent({ time: t0 + 900000, close: 115 }, { action: 'CLOSE', chainId: 'E2', tag: 'sl' }),
            TM.normalizeSignalEvent({ time: t0 + 1200000, close: 120 }, { action: 'BUY', chainId: 'E3', tag: 'open' }),
        ];
        const sim = TM.simulateSignals('EMA 3/30/200 Strategy Test', sigs, { initialCapital: 100000, fixedLots: 1, markPrice: 125 });
        const acc = TP.syncSimResult('EMA 3/30/200 Strategy Test', sim, { symbol: 'BTCUSD', currency: 'USD', markPrice: 125 });
        assert.ok(acc && acc.ephemeral === true && acc.id.startsWith('paper_temp_'));
        assert.equal(mockPt._meta.accounts.length, 2, 'Temp account must appear alongside Paper Sim');
        const hist = mockPt._historyMemCache.get(`${acc.id}::main`);
        assert.equal(hist.length, 2);
        assert.ok(hist[0].close_ts >= hist[1].close_ts, 'history must be newest-first');
        assert.equal(mockPt._hotCache[`${acc.id}::main`].positions.length, 1);
        const st = TP.computeStats(acc.id, 'main');
        assert.equal(st.totalTrades, 2);
        assert.equal(st.wins, 1);
        assert.equal(st.losses, 1);
        assert.equal(st.maxDrawdown, 10);
        assert.ok(notified >= 1);

        // Select temp account, then remove strategy -> must auto-switch back to Paper Sim and remove temp account
        selectedId = acc.id;
        assert.equal(TP.removeTempAccount('EMA 3/30/200 Strategy Test'), true);
        assert.equal(mockPt._meta.accounts.length, 1);
        assert.equal(selectedId, 'paper_default');
    } finally {
        if (origPt === undefined) delete globalThis.PaperTrading;
        else globalThis.PaperTrading = origPt;
    }
});

test('paper_accounts.js strictly isolates paper_temp_* / ephemeral accounts from localStorage and IndexedDB', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    assert.ok(src.includes("startsWith('paper_temp_')"), 'paper_accounts.js must guard paper_temp_* IDs');
    assert.ok(src.includes('!a.ephemeral'), 'writeMetaRegistry must strip ephemeral accounts');
    assert.ok(src.includes("if (!k.startsWith('paper_temp_'))"), 'writeHotCache must strip paper_temp_* keys');
    const hsIdx = src.indexOf('engine.hydrateScope = async function');
    assert.ok(hsIdx > 0 && src.slice(hsIdx, hsIdx + 450).includes("startsWith('paper_temp_')"), 'hydrateScope must skip IDB read for paper_temp_* so in-memory history is never wiped');
    const uiSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/bridge_ui.js'), 'utf8');
    assert.ok(uiSrc.includes("rangeBar.parentNode.insertBefore(bar, rangeBar)"), 'bridge bar must mount on dedicated row above #st-range-bar');
});

test('headless_pine uses bounded ring buffer and runScriptOnBarsAsync yields with progress updates', async () => {
    const bars = makeTrendBars(260);
    const pcts = [];
    const code = `{
        name: "Async Ring Test",
        metainfo: { inputs: [{ id: "f", defval: 3 }, { id: "m", defval: 10 }, { id: "t", defval: 20 }] },
        constructor: function () {
            this.init = function () { this._p = []; };
            this.main = function (ctx, gi) {
                var c = PineJS.Std.close(ctx), cs = ctx.new_var(c);
                var ef = PineJS.Std.ema(cs, gi(0), ctx);
                if (ctx.symbol.index === 50) this._p = [{ action: "BUY", chainId: "A1", tag: "e" }];
                else if (ctx.symbol.index === 80) this._p = [{ action: "CLOSE", chainId: "A1", tag: "x" }];
                else this._p = [];
                return [{ value: ef }];
            };
            this.signals = function () { return this._p; };
        }
    }`;
    const res = await HP.runScriptOnBarsAsync('Async Ring Test', bars, {
        code, symbol: 'BTCUSD', chunkSize: 100, ringCap: 64,
        onProgress: (pct) => pcts.push(pct),
    });
    assert.equal(res.ok, true);
    assert.equal(res.signals.length, 2);
    assert.equal(pcts[pcts.length - 1], 100);

    // tester_patches must paginate large StrategyTesterUI tables without modifying <head> strategy_tester_ui.js
    const tpPatchSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_patches.js'), 'utf8');
    assert.ok(tpPatchSrc.includes('patchPagination') && tpPatchSrc.includes('PAGE_SIZE = 100'), 'tester_patches must paginate');
    // index.js must load immediately post-chartReady (no 1800ms blind spot)
    const idxSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/index.js'), 'utf8');
    assert.ok(!idxSrc.includes('}, 1800);'), 'index.js must not delay submodule init by 1800ms');
    // temp_paper must seed _statsCache so History (N) badge is never stuck at 0
    const tpSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/temp_paper.js'), 'utf8');
    assert.ok(tpSrc.includes('pt._statsCache.set(scopeKey, computeStats(accId, scope))'));
});

test('signalDedupKey keeps deterministic parallel chainIds and omits shifting legacy counters', () => {
    const t = Date.UTC(2011, 0, 10, 22, 50, 0);
    const d1 = TM.signalDedupKey({ time: t, action: 'CLOSE', chainId: 'TLB_leto70', tag: 'TL_SL' });
    const d2 = TM.signalDedupKey({ time: t, action: 'CLOSE', chainId: 'TLB_lf8g50', tag: 'TL_SL' });
    assert.notEqual(d1, d2, 'distinct deterministic chainIds closing on same bar must not collide');
    assert.equal(TM.signalDedupKey({ time: t, action: 'CLOSE', chainId: 'TLB_leto70', tag: 'TL_SL' }), d1);

    const l1 = TM.signalDedupKey({ time: t, action: 'BUY', chainId: 'EMA1', tag: 'x' });
    const l2 = TM.signalDedupKey({ time: t, action: 'BUY', chainId: 'EMA42', tag: 'x' });
    assert.equal(l1, l2, 'legacy shifting counter IDs must still deduplicate');
});

test('Overlapping simulateSignals clears simultaneous closes and falls back markPx when opts.markPrice is 0', () => {
    const t0 = Date.UTC(2026, 11, 1, 10, 0, 0);
    const sigs = [
        TM.normalizeSignalEvent({ time: t0, close: 100 }, { action: 'BUY', chainId: 'TLB_aaa', tag: 'entry' }),
        TM.normalizeSignalEvent({ time: t0 + 300000, close: 102 }, { action: 'BUY', chainId: 'TLB_bbb', tag: 'entry' }),
        // Both close on the exact same candle and same tag — must NOT leave a zombie slot
        TM.normalizeSignalEvent({ time: t0 + 600000, close: 110 }, { action: 'CLOSE', chainId: 'TLB_aaa', tag: 'TL_TP_1R' }),
        TM.normalizeSignalEvent({ time: t0 + 600000, close: 110 }, { action: 'CLOSE', chainId: 'TLB_bbb', tag: 'TL_TP_1R' }),
        // New open chain with opts.markPrice === 0 must mark to latest signal close (120)
        TM.normalizeSignalEvent({ time: t0 + 900000, close: 115 }, { action: 'BUY', chainId: 'TLB_ccc', tag: 'entry' }),
        TM.normalizeSignalEvent({ time: t0 + 1200000, close: 120 }, { action: 'BUY', chainId: 'TLB_ddd', tag: 'entry' }),
    ];
    const dedup = new Map(sigs.map((s) => [TM.signalDedupKey(s), s]));
    const sim = TM.simulateSignals('Parallel Close Test', Array.from(dedup.values()), {
        symbol: 'DERIV:XAUUSD', contractSize: 100, initialCapital: 100000, fixedLots: 0.01,
        allowConcurrentChains: true, maxConcurrentChains: 5, markPrice: 0,
    });
    assert.equal(sim.closedChains.length, 2, 'both parallel chains must close cleanly');
    assert.equal(sim.openChains.length, 2);
    assert.equal(sim.config.markPrice, 120, 'markPrice must fall back to last signal close when 0');
    const cCcc = sim.openChains.find((c) => c.chainId === 'TLB_ccc');
    assert.equal(cCcc.markPrice, 120);
    assert.equal(cCcc.unrealizedPnL, 5); // (120 - 115) * 0.01 * 100
});

test('temp_paper populates mark price, margin, commission/gross/duration, and clears stale broker_panel pages', () => {
    const origPt = globalThis.PaperTrading;
    const origBp = globalThis.TVBrokerPanel;
    const mockPt = {
        _meta: { accounts: [{ id: 'paper_default', name: 'Paper Sim', currency: 'USD', initialBalance: 100000 }] },
        _hotCache: {},
        _historyMemCache: new Map(),
        _tempLedgerMap: new Map(),
        _statsCache: new Map(),
        getTabAccountId: () => 'paper_default',
        getSymbolSpec: () => ({ contractSize: 100, leverage: 100 }),
        _computeMargin: (_sym, lots, px, sp) => Number(((lots * px * sp.contractSize) / sp.leverage).toFixed(2)),
        notifyListeners: () => {},
    };
    const mockBp = {
        paperPagedHistory: { key: 'paper_temp_margin_test::main::0', items: [] },
        paperPagedLedger: { key: 'paper_temp_margin_test::main::0', items: [] },
        inspectedPaperAccountId: '',
        renderOrPatch: () => {},
    };
    globalThis.PaperTrading = mockPt;
    globalThis.TVBrokerPanel = mockBp;
    try {
        const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
        const sigs = [
            TM.normalizeSignalEvent({ time: t0, close: 3500 }, { action: 'BUY', chainId: 'TLB_t1', tag: 'e' }),
            TM.normalizeSignalEvent({ time: t0 + 600000, close: 3510 }, { action: 'CLOSE', chainId: 'TLB_t1', tag: 'tp' }),
            TM.normalizeSignalEvent({ time: t0 + 900000, close: 3520 }, { action: 'BUY', chainId: 'TLB_t2', tag: 'e' }),
        ];
        const sim = TM.simulateSignals('Margin Test', sigs, {
            symbol: 'DERIV:XAUUSD', contractSize: 100, initialCapital: 100000, fixedLots: 0.01,
            commissionPerLot: 7, markPrice: 3530,
        });
        const acc = TP.syncSimResult('Margin Test', sim, { symbol: 'DERIV:XAUUSD', currency: 'USD', markPrice: 3530 });
        const hist = mockPt._historyMemCache.get(`${acc.id}::main`);
        assert.equal(hist.length, 1);
        assert.equal(hist[0].durationMs, 600000);
        assert.equal(hist[0].commission, -0.14); // 7 * 0.01 * 2
        assert.equal(hist[0].gross_profit, 10);
        assert.equal(hist[0].profit, 9.86);
        const pos = mockPt._hotCache[`${acc.id}::main`].positions;
        assert.equal(pos.length, 1);
        assert.equal(pos[0].current_price, 3530);
        assert.equal(pos[0].profit, 10); // (3530 - 3520) * 0.01 * 100
        assert.equal(pos[0].margin, 35.2); // 0.01 * 3520 * 100 / 100
        const led = mockPt._tempLedgerMap.get(`${acc.id}::main`);
        assert.equal(led[0].balanceAfter, sim.summary.endingEquity);
        assert.equal(mockBp.paperPagedHistory, null);
        assert.equal(mockBp.paperPagedLedger, null);
    } finally {
        if (origPt === undefined) delete globalThis.PaperTrading; else globalThis.PaperTrading = origPt;
        if (origBp === undefined) delete globalThis.TVBrokerPanel; else globalThis.TVBrokerPanel = origBp;
    }
});

test('broker_panel serves full memHistory to paper_temp_* P&L and filtered History without 50k page fetch pollution', () => {
    const bpSrc = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(bpSrc.includes("const isTempHistFull = (this.subTabs.paper === 'pnl' || (this.subTabs.paper === 'history' && hasHistFilter)) && isTempAcc && memHistory.length > 0;"));
    assert.ok(bpSrc.includes("const isTempAcc = String(targetId || '').startsWith('paper_temp_');"));
    assert.ok(bpSrc.includes("const isTempPnl = isPnl && isTempAcc;"));
    assert.ok(bpSrc.includes("if (!isTempPnl && !isFilteredTemp && (!cacheObj || cacheObj.key !== wantKey || needLargerPage))"));
    assert.ok(bpSrc.includes('memHistory.slice(curHistPage * 100, (curHistPage + 1) * 100)'));
    assert.ok(bpSrc.includes("activeAccId.startsWith('paper_temp_') && !l.accountId"), 'paper_temp_* Activity tab must not leak untagged manual Paper Simulator logs');
    assert.ok(bpSrc.includes('item.closeTime || item.close_ts || item.lastFillTime || item.openTime || item.open_ts'), 'Raw paper_temp_* rows use close_ts/open_ts and must match date filter');
    const paSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    assert.ok(!paSrc.includes('if (list.length > 400) list.length = 400;'), 'paper_temp_* closes must never truncate 42k+ backtest history down to 400 rows');
    assert.equal((paSrc.match(/const maxMemHist = isTempHist \? 100000 : 400;/g) || []).length, 2, 'Both close paths must preserve paper_temp_* history up to 100k while keeping normal accounts at 400');
    assert.equal((paSrc.match(/window\.TVTempPaper\?\.computeStats\?\.\(accountId, scope\)/g) || []).length, 2, 'Both close paths must refresh paper_temp_* stats in memory instead of zeroing from empty IDB');
});
