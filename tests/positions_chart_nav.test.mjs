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

test('positionToTradeItem builds paired open-position trade item with effective SL/TP & replay cursor', () => {
    const fhr = loadMod('public/features/fyers_history_reconcile.js', {
        TVBarReplay: { isActive: () => false },
    }).TVFyersHistoryReconcile;
    const panel = {
        getEffectiveTarget: (_pos, field) => (field === 'sl' ? { price: 3550 } : { price: 3680 }),
    };
    const t0 = Date.UTC(2026, 11, 22, 10, 0, 0);
    const now = t0 + 3600_000;
    const item = fhr.positionToTradeItem({
        ticket: 9001, symbol: 'DERIV:XAUUSD', type: 'SELL', lots: 0.02,
        open_price: 3600, current_price: 3585, profit: 30, open_ts: t0,
    }, { panel, brokerKey: 'paper', snap: { targetAccount: { id: 'paper_1' } }, nowMs: now });
    assert.equal(item.kind, 'trade');
    assert.equal(item.isOpenInventory, true);
    assert.equal(item.isPosition, true);
    assert.equal(item.type, 'SELL');
    assert.equal(item.openTime, t0);
    assert.equal(item.closeTime, now);
    assert.equal(item.durationMs, 3600_000);
    assert.equal(item.open_price, 3600);
    assert.equal(item.close_price, 3585);
    assert.equal(item.sl, 3550);
    assert.equal(item.tp, 3680);
    assert.equal(item.profit, 30);
});

test('bindRowChartNav plots Positions via jumpChartToTrade (with fallback when open_ts missing)', () => {
    const jumps = [];
    const focused = [];
    const fhr = loadMod('public/features/fyers_history_reconcile.js', {
        TradeUIInstance: { setFocusedOrderTicket: (t) => focused.push(t) },
        tvWidget: { activeChart: () => ({ symbol: () => 'DERIV:XAUUSD', setSymbol: (_s, cb) => cb && cb() }) },
    }).TVFyersHistoryReconcile;

    const posOpen = { ticket: 101, symbol: 'DERIV:XAUUSD', type: 'BUY', lots: 0.01, open_price: 3600, current_price: 3610, open_ts: Date.UTC(2026, 11, 22, 9, 0, 0), sl: 3580, tp: 3650, profit: 10 };
    const posNoTs = { ticket: 102, symbol: 'NSE:NIFTY50-INDEX', side: 1, netQty: 75, netAvg: 25400, ltp: 25420 };
    const mkBtn = (attrs) => ({
        onclick: null,
        classList: { contains: (c) => c === 'tv-bp-sym-chart-btn' },
        getAttribute: (k) => attrs[k] ?? null,
    });
    const btn1 = mkBtn({ 'data-row-kind': 'pos', 'data-ticket': '101', 'data-symbol': 'DERIV:XAUUSD' });
    const btn2 = mkBtn({ 'data-row-kind': 'pos', 'data-ticket': '102', 'data-symbol': 'NSE:NIFTY50-INDEX' });
    const panel = {
        jumpChartToTrade: (item, isPaired) => jumps.push({ item, isPaired }),
        setChartHoverTicket: () => {},
    };
    const slot = { querySelectorAll: () => [btn1, btn2] };
    fhr.bindRowChartNav(slot, { panel, brokerKey: 'paper', snap: { positions: [posOpen, posNoTs], isInspectingOther: false } });

    btn1.onclick({ stopPropagation() {} });
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].isPaired, true);
    assert.equal(jumps[0].item.isPosition, true);
    assert.equal(jumps[0].item.ticket, 101);
    assert.equal(panel._renderedPositionRows.length, 2);
    assert.deepEqual(focused, [101]);

    // Missing open_ts cleanly falls back to symbol focus without calling jumpChartToTrade
    btn2.onclick({ stopPropagation() {} });
    assert.equal(jumps.length, 1);
    assert.ok(focused.includes(102));

    // Symbol fallback when data-ticket is absent or mismatched must match via cleanSym without ReferenceError
    const btn3 = mkBtn({ 'data-row-kind': 'pos', 'data-symbol': 'XAUUSD' });
    fhr.bindRowChartNav({ querySelectorAll: () => [btn3] }, { panel, brokerKey: 'mt5', snap: { positions: [posOpen], isInspectingOther: false } });
    btn3.onclick({ stopPropagation() {} });
    assert.equal(jumps.length, 2);
    assert.equal(jumps[1].item.ticket, 101);
});

test('trade_mark_nav steps through open positions with Position #k / N HUD row', () => {
    const fhr = loadMod('public/features/fyers_history_reconcile.js').TVFyersHistoryReconcile;
    const jumps = [];
    const posList = [
        { ticket: 201, symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3600, open_ts: 1700000100000 },
        { ticket: 202, symbol: 'XAUUSD', type: 'SELL', lots: 0.02, open_price: 3610, open_ts: 1700000200000 },
    ];
    const bp = {
        _renderedPositionRows: posList,
        _renderedHistoryRows: [],
        getBrokerSnapshot: () => ({ positions: posList }),
        jumpChartToTrade: (item) => jumps.push(item),
    };
    let appended = null;
    const btns = {};
    const mkBtn = (act) => ({ onclick: null, disabled: false, getAttribute: () => act });
    const row = {
        id: '', style: {}, innerHTML: '',
        querySelector: (s) => {
            const m = /data-tmn-act="([^"]+)"/.exec(s);
            return m ? (btns[m[1]] ||= mkBtn(m[1])) : null;
        },
    };
    const overlay = { querySelector: () => null, appendChild: (el) => { appended = el; } };
    const nav = loadMod('public/features/indicator_strategy/trade_mark_nav.js', {
        TVBrokerPanel: bp,
        TVFyersHistoryReconcile: fhr,
        document: { getElementById: () => null, createElement: () => row },
    }).TVTradeMarkNav;
    const item = fhr.positionToTradeItem(posList[0], { panel: bp, brokerKey: 'paper', snap: { positions: posList } });
    const ok = nav.attach(overlay, { tradeItem: item, snap: { positions: posList } }, 'paper');
    assert.equal(ok, true);
    assert.ok(appended.innerHTML.includes('Position #2 / 2'));
    assert.ok(appended.innerHTML.includes('#201'));
    btns.older.onclick({ stopPropagation() {} });
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].ticket, 202);
});
