import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadReconcile({ selection = '', onJump, onFocus } = {}) {
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp,
        getSelection: () => selection,
        TradeUIInstance: { setFocusedOrderTicket: (t) => onFocus && onFocus(t) },
        TVBrokerPanelSymbolJump: null,
        tvWidget: { activeChart: () => ({ setSymbol: () => {}, symbol: () => 'OTHER' }) },
        ChartSymbolUtils: null,
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/fyers_history_reconcile.js'), 'utf8'),
        ctx,
        { filename: 'fyers_history_reconcile.js' }
    );
    return ctx;
}

function mkEl({ cls = [], attrs = {}, rowKind = '' } = {}) {
    const map = { ...attrs };
    if (rowKind) map['data-row-kind'] = rowKind;
    return {
        classList: { contains: (c) => cls.includes(c) },
        getAttribute: (k) => (k in map ? map[k] : null),
        onclick: null,
    };
}

test('navigateRowChart jumps to exact open position candle and focuses ticket for MT5/Fyers/Paper rows', () => {
    const jumps = [];
    const focused = [];
    const ctx = loadReconcile({ onFocus: (t) => focused.push(t) });
    const panel = {
        jumpChartToTrade: (item, paired) => jumps.push({ item, paired }),
    };
    const snap = {
        currencySym: '$',
        positions: [
            { ticket: 654779264, symbol: 'XAUUSD', side: 'SELL', lots: 0.01, open_price: 3599.33, open_time: 1766510513 },
        ],
    };
    const row = mkEl({ attrs: { 'data-edit-kind': 'pos', 'data-ticket': '654779264', 'data-symbol': 'XAUUSD' } });
    ctx.TVFyersHistoryReconcile.navigateRowChart(row, { panel, brokerKey: 'mt5', snap });
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].item.symbol, 'XAUUSD');
    assert.equal(jumps[0].item.openTime, 1766510513000);
    assert.deepEqual(focused, [654779264]);
});

test('bindRowChartNav honors text-selection and interactive-element guards on full-row clicks', () => {
    const jumps = [];
    const ctx = loadReconcile({ selection: '#654779264' });
    const row = mkEl({ cls: ['tv-bp-fyers-row'], attrs: { 'data-symbol': 'XAUUSD', 'data-ticket': '654779264' }, rowKind: 'pos' });
    const btn = mkEl({ cls: ['tv-bp-sym-chart-btn'], attrs: { 'data-symbol': 'XAUUSD', 'data-ticket': '654779264' }, rowKind: 'pos' });
    const slot = { querySelectorAll: () => [row, btn] };
    const panel = { jumpChartToTrade: (item) => jumps.push(item) };
    const snap = { positions: [{ ticket: 654779264, symbol: 'XAUUSD', open_time: 1766510513 }] };

    ctx.TVFyersHistoryReconcile.bindRowChartNav(slot, { panel, brokerKey: 'fyers', snap });
    row.onclick({ target: { closest: () => null } });
    assert.equal(jumps.length, 0, 'text selection must block accidental row-click jump');

    btn.onclick({ stopPropagation: () => {} });
    assert.equal(jumps.length, 1, 'explicit Chart button still navigates even with selected text');

    const bp = fs.readFileSync(path.join(REPO, 'public/features/broker_panel.js'), 'utf8');
    assert.match(bp, /!isMobTap && !isBusyRow && !selTxt && !\(e\.target && e\.target\.closest\('\.tv-bp-dbl-edit'\)\) && window\.TVFyersHistoryReconcile\?\.navigateRowChart/);
});
