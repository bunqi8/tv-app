import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadTablesView() {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/pnl/tables_view.js'), 'utf8');
    const sb = { window: {}, globalThis: {}, document: null };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb.TVPnlTablesView;
}

const SAMPLE_TRADES = [
    { symbol: 'NSE:NIFTY2630225500CE', productType: 'Overnight', type: 'BUY', lots: 65, open_price: 223, close_price: 210.65, gross_profit: -802.75, commission: 76.25, profit: -879.00, closeTime: 1770000300000, durationMs: 600000 },
    { symbol: 'NSE:NIFTY26FEB25800PE', productType: 'Overnight', type: 'BUY', lots: 130, open_price: 151.5, close_price: 216, gross_profit: 8385.00, commission: 148.28, profit: 8236.72, closeTime: 1770000500000, durationMs: 1200000 },
    { symbol: 'MCX:GOLDM26OCT141000PE', productType: 'NRML', type: 'SELL', lots: 1, open_price: 500, close_price: 390, gross_profit: 10880.00, commission: 67.47, profit: 10812.53, closeTime: 1770000100000, durationMs: 300000 }
];

const SAMPLE_SYMBOLS = [
    { symbol: 'NSE:NIFTY2620325400CE', count: 1, wins: 1, gross: 43029.98, charges: 137.03, net: 42892.95 },
    { symbol: 'NSE:NIFTY26FEB25700PE', count: 1, wins: 0, gross: -13351.00, charges: 75.73, net: -13426.73 },
    { symbol: 'MCX:GOLDM26OCT141000PE', count: 4, wins: 2, gross: 11100.00, charges: 287.47, net: 10812.53 }
];

const SAMPLE_PERIODS = [
    { key: 'M:2026-05', label: 'May 2026', sortVal: 1, trades: [1, 2, 3], wins: 1, losses: 2, gross: 6932, charges: 949, net: 5983, best: 9000, worst: -2000 },
    { key: 'M:2026-07', label: 'Jul 2026', sortVal: 3, trades: [1, 2], wins: 1, losses: 1, gross: -7220, charges: 486, net: -7706, best: 1000, worst: -8000 },
    { key: 'M:2026-06', label: 'Jun 2026', sortVal: 2, trades: [1, 2, 3, 4], wins: 3, losses: 1, gross: 14000, charges: 1100, net: 12900, best: 7000, worst: -1000 }
];

test('filterAndSortTrades supports search, win/loss outcome filters, and sorting', () => {
    const tv = loadTablesView();
    assert.equal(tv.filterAndSortTrades(SAMPLE_TRADES, { outcome: 'win', isFyers: true }).length, 2);
    assert.equal(tv.filterAndSortTrades(SAMPLE_TRADES, { outcome: 'loss', isFyers: true }).length, 1);
    assert.equal(tv.filterAndSortTrades(SAMPLE_TRADES, { search: 'goldm', isFyers: true })[0].symbol, 'MCX:GOLDM26OCT141000PE');

    const byNetDesc = tv.filterAndSortTrades(SAMPLE_TRADES, { sortKey: 'net_desc', isFyers: true });
    assert.deepEqual(byNetDesc.map((t) => t.profit), [10812.53, 8236.72, -879.00]);

    const byChgDesc = tv.filterAndSortTrades(SAMPLE_TRADES, { sortKey: 'chg_desc', isFyers: true });
    assert.equal(byChgDesc[0].commission, 148.28);

    const byTimeDesc = tv.filterAndSortTrades(SAMPLE_TRADES, { sortKey: 'time_desc', isFyers: true });
    assert.equal(byTimeDesc[0].closeTime, 1770000500000);
});

test('filterAndSortSymbols and sortPeriods order large datasets accurately', () => {
    const tv = loadTablesView();
    assert.equal(tv.filterAndSortSymbols(SAMPLE_SYMBOLS, { search: '25700' }).length, 1);
    assert.equal(tv.filterAndSortSymbols(SAMPLE_SYMBOLS, { sortKey: 'net_desc' })[0].net, 42892.95);
    assert.equal(tv.filterAndSortSymbols(SAMPLE_SYMBOLS, { sortKey: 'net_asc' })[0].net, -13426.73);
    assert.equal(tv.filterAndSortSymbols(SAMPLE_SYMBOLS, { sortKey: 'trades_desc' })[0].count, 4);
    assert.equal(tv.filterAndSortSymbols(SAMPLE_SYMBOLS, { sortKey: 'wr_desc' })[0].symbol, 'NSE:NIFTY2620325400CE');

    assert.deepEqual(tv.sortPeriods(SAMPLE_PERIODS, 'time_desc').map((p) => p.key), ['M:2026-07', 'M:2026-06', 'M:2026-05']);
    assert.deepEqual(tv.sortPeriods(SAMPLE_PERIODS, 'net_desc').map((p) => p.key), ['M:2026-06', 'M:2026-05', 'M:2026-07']);
    assert.deepEqual(tv.sortPeriods(SAMPLE_PERIODS, 'wr_desc').map((p) => p.key), ['M:2026-06', 'M:2026-07', 'M:2026-05']);
});

test('renderExplorerHtml renders full-width tabs, split mode, focus mode, and aligned absIdx', () => {
    const tv = loadTablesView();
    const theme = { bg: '#fff', subBg: '#f8fafc', border: '#e2e8f0', text: '#0f172a', muted: '#64748b', accent: '#2962ff', pillBg: '#f1f5f9', isDark: false };
    const baseCtx = {
        brokerKey: 'fyers', isFyers: true, sym: '₹', pxDec: 2, qtyDec: 0, theme, gran: 'month',
        periodsAsc: SAMPLE_PERIODS, symbolRows: SAMPLE_SYMBOLS, baseTrades: SAMPLE_TRADES,
        selPeriod: null, selPeriodKey: '', symChipHtml: '', activeSymLabel: '', symMatchesRow: () => false,
        inspectTrade: null, formatTime: () => '21 Dec 10:00', fmtDur: () => '10m',
        fmtNum: (n, d = 2) => Number(n || 0).toFixed(d),
        fmtSigned: (n, s = '₹') => `${n >= 0 ? '+' : '-'}${s}${Math.abs(Number(n || 0)).toFixed(2)}`,
        svgChart: '<svg></svg>', isFullscreen: true, isMob: false, mobSec: 'all', snap: null,
        tradesPgState: { page: 1, pageSize: 100 }, symbolsPgState: { page: 1, pageSize: 100 }, periodsPgState: { page: 1, pageSize: 100 }
    };

    const outTabs = tv.renderExplorerHtml({ ...baseCtx, state: { tab: 'trades', layout: 'tabs', expanded: true, tradeSort: 'net_desc' } });
    assert.equal(outTabs.isExpanded, true);
    assert.deepEqual(outTabs.shownTrades.map((t) => t.profit), [10812.53, 8236.72, -879.00]);
    assert.ok(outTabs.html.includes('data-pnl-idx="0"'));
    assert.ok(outTabs.html.includes('tv-pnl-exp-focus-btn'));
    assert.ok(outTabs.html.includes('Show Charts'));

    const outSym = tv.renderExplorerHtml({ ...baseCtx, state: { tab: 'symbols', layout: 'tabs', search: 'GOLDM' } });
    assert.ok(outSym.html.includes('MCX:GOLDM26OCT141000PE'));
    assert.ok(!outSym.html.includes('NSE:NIFTY26FEB25700PE'));

    const outSplit = tv.renderExplorerHtml({ ...baseCtx, state: { layout: 'split', splitSide: 'periods' } });
    assert.ok(outSplit.html.includes('tv-pnl-exp-split'));
    assert.ok(outSplit.html.includes('Jul 2026'));
    assert.ok(outSplit.html.includes('data-pnl-idx="0"'));
});
