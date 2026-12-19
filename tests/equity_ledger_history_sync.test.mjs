import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTheme() {
    return {
        isDark: false,
        bg: '#ffffff',
        subBg: '#f8fafc',
        text: '#131722',
        muted: '#64748b',
        border: '#e2e8f0',
        pillBg: '#f1f5f9',
        accent: '#2962ff',
    };
}

test('TVExecNotify single-ticket close upgrades trade:<ticket> toast with replaceMessage instead of (2) Positions Closed', () => {
    const shownCalls = [];
    const sb = {
        window: {},
        TradeUIInstance: {},
        TVNotify: {
            hasGroup: (gk) => gk === 'trade:9934588',
            show: (opts) => { shownCalls.push(opts); return 'nt_1'; },
        },
        console,
        setTimeout: (fn) => 0,
        clearTimeout: () => {},
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_exec_notify.js'), 'utf8'), sb);

    const handled = sb.window.TVExecNotify.handleMt5UiNotif({ api: {} }, {
        type: 'closed',
        ticket: 9934588,
        symbol: 'XAUUSD',
        side: 'BUY',
        lots: 0.01,
        profit: 0.17,
        accountName: 'Deriv-DemoNoSwap',
    });

    assert.equal(handled, true);
    assert.equal(shownCalls.length, 1);
    assert.equal(shownCalls[0].groupKey, 'trade:9934588');
    assert.equal(shownCalls[0].replaceMessage, true);
    assert.match(shownCalls[0].message, /Position Closed · #9934588: BUY 0\.01 XAUUSD \(\+\$0\.17\)/);
    assert.doesNotMatch(shownCalls[0].message, /\(2\)/);
});

test('TVExecNotify.formatGroupDisplay never emits fake (2) BTCUSD · 1 BUY for mixed open+close status lines', () => {
    const mod = require(path.join(ROOT, 'public/features/mt5_exec_notify.js'));
    const st = { items: [], totalCount: 0, batchTitle: '' };
    const openMsg = '1-Click Fill: ✓ [Deriv-DemoNoSwap] 1-Click BUY 0.01 BTCUSD filled @ 46962.33 (#202905108)';
    const closeMsg = 'Position Closed: Ticket #202905108 (Closed via WS · 42ms)';
    mod.formatGroupDisplay(st, openMsg, '', openMsg);
    const out = mod.formatGroupDisplay(st, closeMsg, '', closeMsg);
    assert.equal(out, closeMsg);
    assert.doesNotMatch(out, /\(2\)/);
    assert.doesNotMatch(out, /1 BUY/);
    const draftSrc = fs.readFileSync(path.join(ROOT, 'public/features/draft_order_modes.js'), 'utf8');
    assert.match(draftSrc, /!opts\.replaceMessage/);
    assert.match(draftSrc, /replaceMessage:\s*Boolean\(tktM\)/);
});

test('MT5Client.fetchOrderHistory resolves canonId IDB key, fetches incremental deltas, and self-heals gaps', async () => {
    const store = new Map();
    const idbDb = new Map();
    const initialDeals = Array.from({ length: 400 }, (_, i) => ({
        ticket: 1000 + i,
        symbol: 'XAUUSD',
        entry: i % 2 === 0 ? 'IN' : 'OUT',
        type: 'BUY',
        volume: 0.01,
        price: 3650,
        profit: i % 2 === 0 ? 0 : 0.15,
        time: 1797500000000 + i * 1000,
        time_server_ms: 1797507200000 + i * 1000,
    }));
    // Seed IndexedDB under canonId format (login_server) while fetchOrderHistory is called with internal id ('acc_internal_1')
    idbDb.set('202905108_Deriv-Demo', {
        history: initialDeals,
        syncManifest: { totalDeals: 400, complete: true, maxTime: 1797500399000 }
    });

    const deltaDeal = {
        ticket: 2001,
        symbol: 'XAUUSD',
        entry: 'OUT',
        type: 'BUY',
        volume: 0.01,
        price: 3655,
        profit: 0.25,
        time: 1797600000000,
        time_server_ms: 1797607200000,
    };
    const missingOldDeal = {
        ticket: 900,
        symbol: 'EURUSD',
        entry: 'OUT',
        type: 'SELL',
        volume: 0.01,
        price: 1.05,
        profit: 1.1,
        time: 1797400000000,
        time_server_ms: 1797407200000,
    };

    const wsPayloads = [];
    let gapSimulate = false;

    const sb = {
        window: {},
        localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, String(v)) },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        navigator: { onLine: true },
        indexedDB: { open: () => ({}) },
        addEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        TVAccountArchiveDB: {
            getRecords: async (_b, key) => idbDb.get(key) || null,
            saveAccountSnapshot: async (_b, meta, rec) => {
                idbDb.set(meta.canonId || meta.accountId, { history: rec.history, syncManifest: rec.syncManifest });
            },
        },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ status: 'online' }) }),
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_history_sync.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const api = sb.window.MT5API;
    api.endpoints = [{ id: 'ep1', name: 'oracle', url: 'https://example.invalid', enabled: true, status: 'online', apiKey: 'k' }];
    api.accounts = [{ id: 'acc_internal_1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', is_connected: true }];
    api.activeAccountId = 'acc_internal_1';
    api.syncAccounts = async () => {};
    api.wsRequest = async (_epId, payload) => {
        wsPayloads.push(payload);
        if (!gapSimulate) {
            // Normal incremental delta: only 1 new deal, server total = 401
            return { success: true, history: [deltaDeal], total_deals: 401, is_delta: true };
        }
        // Gap scenario: bridge reports total_deals = 402 but delta only sent 1 deal -> forces full backfill on second call
        if (payload.from_ts > 0) {
            return { success: true, history: [deltaDeal], total_deals: 402, is_delta: true };
        }
        return { success: true, history: [missingOldDeal, ...initialDeals, deltaDeal], total_deals: 402, is_delta: false };
    };

    const resDelta = await api.fetchOrderHistory('acc_internal_1');
    assert.equal(wsPayloads.length, 1);
    assert.ok(wsPayloads[0].from_ts > 0, 'Expected incremental from_ts when IDB has full history');
    assert.equal(resDelta.length, 401);
    assert.equal(api.getCachedOrderHistorySync('acc_internal_1').length, 401);

    // Trigger gap detection: server says 402 deals total while merged is 401 -> full backfill self-heal
    gapSimulate = true;
    wsPayloads.length = 0;
    const resHealed = await api.fetchOrderHistory('acc_internal_1');
    assert.equal(wsPayloads.length, 2);
    assert.ok(wsPayloads[0].from_ts > 0);
    assert.equal(wsPayloads[1].from_ts, undefined, 'Expected full backfill without from_ts after count mismatch');
    assert.equal(resHealed.length, 402);
});

test('TVEquityCurveInteractive decimates 10k points keeping peak/trough pins and supports Sequence & Time Scale', () => {
    const sb = { window: {}, console };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/equity_curve_interactive.js'), 'utf8'), sb);
    const mod = sb.window.TVEquityCurveInteractive;

    const pts = [];
    const t0 = Date.UTC(2026, 11, 5, 10, 0, 0);
    const tBurst = Date.UTC(2026, 11, 18, 15, 52, 0);
    let run = 0;
    let peak = 0;
    for (let i = 0; i < 10000; i++) {
        const net = i === 150 ? -13000 : (i === 151 ? 17500 : (i % 2 === 0 ? 1.2 : -1.0));
        run += net;
        if (run > peak) peak = run;
        const dd = Math.max(0, peak - run);
        pts.push({
            tMs: i < 140 ? (t0 + i * 3600000) : (tBurst + (i - 140) * 1000),
            eq: run,
            peak,
            dd,
            sym: 'XAUUSD',
            type: 'BUY',
            lots: 0.01,
            net,
        });
    }

    const seqModel = mod.buildCurveModel(pts, 'sequence');
    assert.ok(seqModel.keep.length <= 650, `Expected <= 650 vertices, got ${seqModel.keep.length}`);
    assert.ok(seqModel.keep.includes(seqModel.peakIdx), 'Peak index must survive decimation');
    assert.ok(seqModel.keep.includes(seqModel.troughIdx), 'Max DD trough index must survive decimation');

    const timeModel = mod.buildCurveModel(pts, 'time');
    assert.equal(timeModel.isTimeMode, true);
    // Trough on Dec 18 should sit near the far right (>= 0.9) in Time Scale vs near left (< 0.1) in Sequence mode
    assert.ok(seqModel.xNorm[seqModel.troughIdx] < 0.1);
    assert.ok(timeModel.xNorm[timeModel.troughIdx] > 0.9);

    const html = mod.renderHtml({ equityPoints: pts, sym: '$', theme: makeTheme(), mode: 'time', instanceKey: 'mt5' });
    assert.ok(html.includes('Max DD Trough'));
    assert.ok(html.includes('Peak'));
    assert.ok(html.includes('tv-pnl-eq-xhair'));
});

test('TVMt5Ledger builds reconciled chronological ledger filtering Deposits, Withdrawals, Settlements & Open Fees', () => {
    const sb = { window: {}, console };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_ledger.js'), 'utf8'), sb);
    const mod = sb.window.TVMt5Ledger;

    const deals = [
        { ticket: 1, type: 'BALANCE', entry: 'IN', symbol: 'BALANCE', volume: 0, price: 0, profit: 10000, swap: 0, commission: 0, fee: 0, time: 1796460000000, comment: 'Virtual Deposit' },
        { ticket: 2, type: 'BUY', entry: 'IN', symbol: 'XAUUSD', volume: 0.1, price: 3650, profit: 0, swap: 0, commission: 0, fee: 0, time: 1796460100000 },
        { ticket: 3, type: 'SELL', entry: 'OUT', symbol: 'XAUUSD', volume: 0.1, price: 3655, profit: 50, swap: -1, commission: -2, fee: 0, time: 1796460200000, comment: 'Closed' },
        { ticket: 4, type: 'BALANCE', entry: 'OUT', symbol: 'BALANCE', volume: 0, price: 0, profit: -500, swap: 0, commission: 0, fee: 0, time: 1796460300000, comment: 'Withdrawal' },
    ];
    // Live balance: 10000 + (50 - 1 - 2) - 500 = 9547
    const built = mod.buildMt5Ledger(deals, 9547);
    assert.equal(built.entries.length, 3, 'Zero-fee IN deal #2 should be omitted from balance ledger');
    assert.equal(built.summary.openingBalance, 0);
    assert.equal(built.summary.deposits, 10000);
    assert.equal(built.summary.withdrawals, 500);
    assert.equal(built.summary.tradingNet, 47);
    assert.equal(built.summary.closingBalance, 9547);
    assert.equal(built.entries[0].runningBalance, 9547);
    assert.equal(built.entries[1].runningBalance, 10047);
    assert.equal(built.entries[2].runningBalance, 10000);

    const html = mod.renderHtml({
        snap: { balance: 9547, currencySym: '$', history: deals },
        state: { txFilter: 'all', limit: 200 },
        theme: makeTheme(),
        thStyle: '',
        formatTime: (t) => String(t),
    });
    assert.ok(html.includes('Deposit'));
    assert.ok(html.includes('Withdrawal'));
    assert.ok(html.includes('Trade Settlement'));
    assert.ok(html.includes('9,547.00'));
});

test('Fyers buildUnifiedExecutionHistory scales MCX /tradebook lots by qtyMulti_com so overnight trades close properly', () => {
    const sb = {
        window: {},
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        addEventListener: () => {},
        dispatchEvent: () => {},
        CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
        console,
        setTimeout: (fn) => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
    };
    sb.window = sb;
    sb.window.FyersAPI = {
        getAccounts: () => [],
        getActiveAccount: () => null,
        getActiveAccountId: () => '',
        addAccountUpdatedListener: () => {},
        rateLimiter: {},
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/prop_audit.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8'), sb);

    const positions = [{ symbol: 'MCX:GOLDM26DEC121000PE', productType: 'MARGIN', netQty: 0, qtyMulti_com: 10, realized_profit: 1200 }];
    const trades = [{
        id: 'tb_1', tradeNumber: '26121800001038-870000528', orderNumber: '26121800001038',
        symbol: 'MCX:GOLDM26DEC121000PE', productType: 'MARGIN', type: 'SELL', side: -1,
        tradedQty: 1, lots: 1, volume: 1, tradePrice: 718, price: 718, tradeValue: 718,
        time: Date.UTC(2026, 11, 18, 3, 30, 9), updatedAtMs: Date.UTC(2026, 11, 18, 3, 30, 9),
    }];
    const historyTrades = [{
        id: 'ht_1', tradeNumber: '26121700009999-111', orderNumber: '26121700009999',
        symbol: 'MCX:GOLDM26DEC121000PE', productType: 'MARGIN', type: 'BUY', side: 1,
        tradedQty: 10, lots: 10, volume: 10, tradePrice: 598, price: 598, tradeValue: 5980,
        time: Date.UTC(2026, 11, 17, 18, 13, 24), updatedAtMs: Date.UTC(2026, 11, 17, 18, 13, 24),
    }];

    const unified = sb.window.FyersAPI.buildUnifiedExecutionHistory(positions, trades, historyTrades);
    assert.equal(unified.length, 2);
    const sellLeg = unified.find(x => x.type === 'SELL');
    assert.equal(sellLeg.tradedQty, 10);
    assert.equal(sellLeg.tradeValue, 7180);

    const campaigns = sb.window.TVPropAudit.buildZeroToZeroCampaigns(unified, { mode: 'zero_to_zero' });
    assert.equal(campaigns.length, 1);
    assert.equal(campaigns[0].isOpenInventory, false);
    assert.equal(campaigns[0].gross_profit, 1200);
    assert.equal(campaigns[0].time, trades[0].time);
});

test('MT5API and FyersAPI formatAccountLabel include both Nickname/Name and ID', () => {
    const store = new Map();
    const sb = {
        window: {},
        localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        navigator: { onLine: true },
        indexedDB: { open: () => ({}) },
        addEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ status: 'online' }) }),
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    sb.window.MT5API.accounts = [{ id: 'acc_m', login: 41350805, nickname: 'Deriv-Demo', server: 'Deriv-Demo' }];
    assert.equal(sb.window.MT5API.formatAccountLabel('acc_m'), 'Deriv-Demo (#41350805)');
    assert.equal(sb.window.MT5API.formatAccountLabel(41350805), 'Deriv-Demo (#41350805)');

    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/fyers_api.js'), 'utf8'), sb);
    const fy = sb.window.FyersAPI;
    assert.equal(fy.formatAccountLabel({ id: 'fy1', fyId: 'YA11841', displayName: 'ABHINAV UPADHYAY' }), 'ABHINAV UPADHYAY (YA11841)');
});

test('Fyers incremental sync preserves current-FY manifest rowCount when 2-day delta returns 0 rows', async () => {
    const urls = [];
    const curStart = (() => {
        const d = new Date(Date.now() + 19800000);
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        return m >= 4 ? y : (y - 1);
    })();
    const curFyKey = `FY${curStart}-${curStart + 1}`;
    const fyFloor = `${curStart}-04-01`;
    const todayIst = new Date(Date.now() + 19800000).toISOString().slice(0, 10);

    const sb = {
        window: {},
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        addEventListener: () => {},
        dispatchEvent: () => {},
        CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
        URLSearchParams,
        console,
        setTimeout: (fn, ms, ...a) => setTimeout(fn, Math.min(Number(ms) || 0, 20), ...a),
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        fetch: async (url) => {
            urls.push(String(url));
            return { ok: true, status: 200, json: async () => ({ s: 'ok', data: [] }) };
        },
    };
    sb.window = sb;
    sb.window.FyersAPI = {
        token: 'APP123:tok',
        getAccounts: () => [{ id: 'TEST01', fyId: 'TEST01', apiAccessToken: 'APP123:tok' }],
        getActiveAccount: () => ({ id: 'TEST01', fyId: 'TEST01', apiAccessToken: 'APP123:tok' }),
        getActiveAccountId: () => 'TEST01',
        addAccountUpdatedListener: () => {},
        rateLimiter: {},
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8'), sb);
    const engine = sb.window.FyersAPI.accountStream;
    clearTimeout(engine._eagerHistoryTimer);

    // Seed cached FY rows (e.g. 2 trades & 3 orders from earlier in current FY) whose manifest was overwritten to 0
    engine.state.historyTrades = [
        { tradeNumber: 't1', updatedAtMs: Date.parse(`${curStart}-06-15T10:00:00+05:30`), time: Date.parse(`${curStart}-06-15T10:00:00+05:30`) },
        { tradeNumber: 't2', updatedAtMs: Date.parse(`${curStart}-07-10T10:00:00+05:30`), time: Date.parse(`${curStart}-07-10T10:00:00+05:30`) },
    ];
    engine.state.historyOrders = [
        { id_fyers: 'o1', updatedAtMs: Date.parse(`${curStart}-06-15T10:00:00+05:30`), time: Date.parse(`${curStart}-06-15T10:00:00+05:30`) },
        { id_fyers: 'o2', updatedAtMs: Date.parse(`${curStart}-07-10T10:00:00+05:30`), time: Date.parse(`${curStart}-07-10T10:00:00+05:30`) },
        { id_fyers: 'o3', updatedAtMs: Date.parse(`${curStart}-08-12T10:00:00+05:30`), time: Date.parse(`${curStart}-08-12T10:00:00+05:30`) },
    ];
    engine._historySyncMeta.fyKey = curFyKey;
    engine._historySyncMeta.fullHistoryComplete = true;
    engine._historySyncMeta.lastIncrementalDate = todayIst;
    engine._setManifestCell(curFyKey, 'trades', { status: 'verified', httpStatus: 200, rowCount: 0, fromDate: todayIst, toDate: todayIst });
    engine._setManifestCell(curFyKey, 'orders', { status: 'verified', httpStatus: 200, rowCount: 0, fromDate: todayIst, toDate: todayIst });
    engine._reconcileManifestRowCounts();
    assert.equal(engine._getManifestCell(curFyKey, 'trades').rowCount, 2);
    assert.equal(engine._getManifestCell(curFyKey, 'orders').rowCount, 3);

    // Run incremental sync returning 0 new rows -> rowCount must remain 2 & 3, NOT reset to 0
    await engine.syncAllHistoricalReports({ force: true, includeReports: false });
    assert.equal(engine._getManifestCell(curFyKey, 'trades').rowCount, 2);
    assert.equal(engine._getManifestCell(curFyKey, 'orders').rowCount, 3);
    assert.equal(engine._getManifestCell(curFyKey, 'trades').fromDate, fyFloor);

    // Force-full current FY must pass explicit from_date & to_date instead of omitting them
    urls.length = 0;
    await engine.syncAllHistoricalReports({ force: true, forceFull: true, includeBackfill: false, includeReports: false });
    const trCall = urls.find((u) => u.includes('/trade-history'));
    assert.ok(trCall && trCall.includes(`from_date=${fyFloor}`) && trCall.includes(`to_date=${todayIst}`));
});

test('TVFyersHistoryReconcile normalizes MCX tradebook lots + value and renders Lots x Size = Qty across Positions, Orders, Trades & P&L', () => {
    const sb = {
        window: {},
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        addEventListener: () => {},
        dispatchEvent: () => {},
        CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
        console,
        setTimeout: (fn) => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
    };
    sb.window = sb;
    sb.window.FyersAPI = {
        getAccounts: () => [],
        getActiveAccount: () => null,
        getActiveAccountId: () => '',
        addAccountUpdatedListener: () => {},
        rateLimiter: {},
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8'), sb);

    const R = sb.window.TVFyersHistoryReconcile;
    const engine = sb.window.FyersAPI.accountStream;
    const theme = makeTheme();

    // 1. normalizeTrade converts MCX /tradebook raw 1 lot @ 718 (val 718) -> 10 qty (1 lot x 10), value 7180 without double-scaling
    const normTb = engine.normalizeTrade({
        id_fill: '26121800001038-870000528',
        id: '26121800001038',
        symbol: 'MCX:GOLDM26DEC121000PE',
        product_type: 'MARGIN',
        tran_side: -1,
        qty_traded: 1,
        price_traded: 718,
        traded_val: 718,
        fill_time: '18-Dec-2026 09:00:09'
    });
    assert.equal(normTb.tradedQty, 10);
    assert.equal(normTb.tradeValue, 7180);
    assert.equal(normTb.lotsCount, 1);
    assert.equal(normTb.lotSize, 10);

    // Calling buildUnifiedExecutionHistory afterward must keep 10 / 7180 (never 100 / 71800)
    const unified = engine.buildUnifiedExecutionHistory([], [normTb], []);
    assert.equal(unified.length, 1);
    assert.equal(unified[0].tradedQty, 10);
    assert.equal(unified[0].tradeValue, 7180);

    // 2. Position cell renders BOTH total qty & lots (0 qty (10B/10S) + 0 lots (1B/1S) · ×10/lot)
    const posHtml = R.formatPositionQtyCell({
        symbol: 'MCX:GOLDM26DEC121000PE',
        netQty: 0,
        buyQty: 1,
        sellQty: 1,
        qtyMulti_com: 10
    }, theme);
    assert.ok(posHtml.includes('10B/10S'));
    assert.ok(posHtml.includes('0 lots (1B/1S)'));
    assert.ok(posHtml.includes('×10/lot'));

    // 3. Order cell renders total qty & lot x size (10 / 10 qty + 1 / 1 lot x 10)
    const ordHtml = R.formatOrderQtyCell({
        symbol: 'MCX:GOLDM26DEC121000PE',
        qty: 1,
        tradedQty: 1,
        filledQty: 1,
        remainingQuantity: 0
    }, null, theme, 'hist');
    assert.ok(ordHtml.includes('10'));
    assert.ok(ordHtml.includes('1 / 1 lot × 10'));

    // 4. Trade / History / P&L cells render BOTH 90 qty and 9 lots x 10 for MCX:GOLDM26NOV125000CE
    const histCell = R.formatQtyCell({
        item: { symbol: 'MCX:GOLDM26NOV125000CE', tradedQty: 90, lots: 90, type: 'BUY' },
        theme,
        isFyers: true
    });
    assert.ok(histCell.includes('<strong>90</strong>'));
    assert.ok(histCell.includes('9 lots × 10'));

    // 5. Equity cash remains clean single number without x1 noise
    const eqCell = R.formatQtyCell({
        item: { symbol: 'NSE:RELIANCE-EQ', tradedQty: 15, lots: 15, type: 'BUY' },
        theme,
        isFyers: true
    });
    assert.equal(eqCell, '15');
});

test('FyersSymbolSpec loads public segment specs, openBrokerSymbolChart switches tickers cleanly, and MT5 ledger has no errBanner ReferenceError', async () => {
    const bpCode = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    const renderBodyMatch = bpCode.match(/if \(activeSub === 'ledger' && brokerKey === 'mt5'\)[\s\S]{0,400}/);
    assert.ok(renderBodyMatch, 'MT5 ledger branch should exist in broker_panel.js');
    assert.doesNotMatch(renderBodyMatch[0], /errBanner/, 'renderBodyHtml MT5/Fyers ledger must not reference undefined errBanner');

    const switched = [];
    const focused = [];
    const jumped = [];
    const sb = {
        window: {},
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        console,
        AbortSignal,
        setTimeout: (fn) => { fn(); return 0; },
        clearTimeout: () => {},
        fetch: async (url) => {
            if (String(url).includes('NSE_FO.csv')) {
                return {
                    ok: true,
                    status: 200,
                    text: async () => '101126122935000,NIFTY 26 DEC FUT,14,65,0.05,,0915-1530,2026-12-18,1798538400,NSE:NIFTY26DECFUT,10,11,35000,NIFTY,26000,-1.0,XX,101000000026000\n'
                };
            }
            return { ok: false, status: 404 };
        },
        tvWidget: {
            activeChart: () => ({
                symbol: () => 'DERIV:XAUUSD',
                setSymbol: (sym, cb) => { switched.push(sym); if (typeof cb === 'function') cb(); }
            })
        },
        TradeUIInstance: {
            setFocusedOrderTicket: (t) => focused.push(t)
        },
        MT5API: {
            getCleanBrokerExchange: () => 'DERIV'
        },
        FyersAPI: {},
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);

    // 1. Synchronous fallback spec works immediately for MCX
    const gSpec = sb.window.FyersAPI.getSymbolSpec('MCX:GOLDM26DEC121000PE');
    assert.equal(gSpec.qty_multiplier, 10);
    assert.equal(gSpec.min_lot, 1);

    // 2. Async ensureSymbolSpec fetches exact NSE_FO CSV spec (no token required) & refines F&O lot breakdown
    const nSpec = await sb.window.FyersAPI.ensureSymbolSpec('NSE:NIFTY26DECFUT');
    assert.equal(nSpec.min_lot, 65);
    assert.equal(nSpec.tick_size, 0.05);
    const nBd = sb.window.TVFyersHistoryReconcile.resolveFyersQtyBreakdown({ symbol: 'NSE:NIFTY26DECFUT', tradedQty: 130, lots: 130 }, null, 'trade');
    assert.equal(nBd.lotsUsed, 2);
    assert.equal(nBd.perLotSize, 65);

    // 3. openBrokerSymbolChart handles MT5 position ticket switch + Tradebook execution jump
    const fakePanel = {
        jumpChartToTrade: (it) => { jumped.push(it.tradeNumber || it.ticket); return true; },
        setChartHoverTicket: () => {}
    };
    sb.window.TVFyersHistoryReconcile.openBrokerSymbolChart({
        panel: fakePanel,
        brokerKey: 'mt5',
        symbol: 'EURUSD',
        item: { ticket: 991122, symbol: 'EURUSD' },
        snap: { targetAccount: { id: 'a1' } }
    });
    assert.deepEqual(switched, ['DERIV:EURUSD']);
    assert.deepEqual(focused, [991122]);

    sb.window.TVFyersHistoryReconcile.openBrokerSymbolChart({
        panel: fakePanel,
        brokerKey: 'fyers',
        symbol: 'MCX:GOLDM26DEC121000PE',
        item: { tradeNumber: 'T123', isExecutionFill: true, symbol: 'MCX:GOLDM26DEC121000PE', time: 1797600000000, tradePrice: 718 },
        snap: { brokerKey: 'fyers' }
    });
    assert.deepEqual(jumped, ['T123']);
});

test('FyersSymbolSpec queries indus multiSymbols with raw webuiAccessToken (no Bearer) and preserves IDB cache when offline', async () => {
    const idbSym = new Map();
    const idbSeg = new Map();
    const fetchCalls = [];
    let apiDown = false;

    const fakeDb = {
        objectStoreNames: { contains: () => true },
        transaction: (store) => ({
            objectStore: () => {
                const m = store === 'symbols' ? idbSym : idbSeg;
                return {
                    get: (k) => { const req = { result: m.get(k) || null }; queueMicrotask(() => req.onsuccess && req.onsuccess()); return req; },
                    getAll: () => { const req = { result: Array.from(m.values()) }; queueMicrotask(() => req.onsuccess && req.onsuccess()); return req; },
                    put: (v) => { m.set(v.symbol || v.segKey, v); const req = { result: true }; queueMicrotask(() => req.onsuccess && req.onsuccess()); return req; }
                };
            }
        })
    };
    const fakeIdb = {
        open: () => {
            const req = { result: fakeDb };
            queueMicrotask(() => req.onsuccess && req.onsuccess({ target: { result: fakeDb } }));
            return req;
        }
    };

    const makeSb = () => {
        const sb = {
            window: {},
            document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
            console,
            AbortSignal,
            indexedDB: fakeIdb,
            setTimeout: (fn) => 0,
            clearTimeout: () => {},
            fetch: async (url, init = {}) => {
                fetchCalls.push({ url: String(url), headers: init.headers || {} });
                if (apiDown) throw new Error('Network offline');
                if (String(url).includes('/indus/data/v1/multiSymbols')) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            code: 200,
                            s: 'ok',
                            data: [
                                {
                                    code: 200,
                                    s: 'ok',
                                    value: [{
                                        symbol: 'NSE:NIFTY26DECFUT',
                                        lot_size: 65,
                                        qty_mul: 1,
                                        tick_size: 0.1,
                                        minmov: 10,
                                        price_scale: 100,
                                        vol_freeze_qty: 1755,
                                        upper_circuit: 28277.1,
                                        lower_circuit: 23135.9,
                                        session: '0915-1545|1815-1915:'
                                    }]
                                },
                                {
                                    code: 200,
                                    s: 'ok',
                                    value: [{
                                        symbol: 'MCX:GOLDM26DEC121000PE',
                                        lot_size: 1,
                                        qty_mul: 10,
                                        tick_size: 0.5,
                                        minmov: 50,
                                        price_scale: 100,
                                        vol_freeze_qty: 100
                                    }]
                                }
                            ]
                        })
                    };
                }
                return { ok: false, status: 404 };
            },
            FyersAPI: {
                getActiveAccount: () => ({ id: 'acc1', webuiAccessToken: 'eyJhb.dummy_webui_jwt' }),
                getDecryptedAccount: async (a) => a
            }
        };
        sb.window = sb;
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8'), sb);
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);
        return sb;
    };

    const sb1 = makeSb();
    const resMap = await sb1.window.FyersAPI.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT', 'MCX:GOLDM26DEC121000PE']);
    const multiCall = fetchCalls.find((c) => c.url.includes('/indus/data/v1/multiSymbols'));
    assert.ok(multiCall);
    assert.equal(multiCall.headers.authorization, 'eyJhb.dummy_webui_jwt', 'Must send raw webui token without Bearer prefix');
    assert.equal(resMap['NSE:NIFTY26DECFUT'].lot_size, 65);
    assert.equal(resMap['NSE:NIFTY26DECFUT'].tick_size, 0.1);
    assert.equal(resMap['NSE:NIFTY26DECFUT'].vol_freeze_qty, 1755);
    assert.equal(resMap['MCX:GOLDM26DEC121000PE'].qty_multiplier, 10);
    assert.equal(resMap['MCX:GOLDM26DEC121000PE'].tick_size, 0.5);
    assert.ok(idbSym.has('NSE:NIFTY26DECFUT'), 'Must persist live spec into IDB symbols store');

    // Reload with API unavailable -> must still serve cached rich multiSymbols spec from IDB
    apiDown = true;
    const sb2 = makeSb();
    const cachedSpec = await sb2.window.FyersAPI.ensureSymbolSpec('NSE:NIFTY26DECFUT');
    assert.equal(cachedSpec.lot_size, 65);
    assert.equal(cachedSpec.tick_size, 0.1);
    assert.equal(cachedSpec.vol_freeze_qty, 1755);
    assert.equal(cachedSpec.source, 'fyers_indus_multiSymbols');
});
