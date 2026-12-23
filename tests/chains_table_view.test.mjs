import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(rel) {
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Intl,
        setTimeout, clearTimeout,
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'), ctx, { filename: rel });
    return ctx;
}

test('TVBrokerUIKit csvCell, buildCsv, and pagination produce consistent RFC-4180 output', () => {
    const kit = load('public/features/broker_ui_kit.js').TVBrokerUIKit;
    assert.equal(kit.csvCell('plain'), 'plain');
    assert.equal(kit.csvCell('a,b'), '"a,b"');
    assert.equal(kit.csvCell('say "hi"'), '"say ""hi"""');
    const csv = kit.buildCsv(['A', 'B'], [['x,1', 'y"2'], [10, 20]]);
    assert.equal(csv, 'A,B\r\n"x,1","y""2"\r\n10,20');

    const pg = kit.paginate(Array.from({ length: 275 }, (_, i) => i), 2, 100);
    assert.equal(pg.page, 2);
    assert.equal(pg.totalPages, 3);
    assert.equal(pg.start, 100);
    assert.equal(pg.end, 200);
    const html = kit.renderPaginationHtml('chains', pg, {});
    assert.ok(html.includes('101–200') && html.includes('275') && html.includes('data-pg-key="chains"') && html.includes('100/pg'));
});

test('TVChainsTableView filters chains by status/outcome/side/search/date and exports full itemized CSV rows', () => {
    const ctv = load('public/features/indicator_strategy/chains_table_view.js').TVChainsTableView;
    const t1 = Date.parse('2026-01-10T10:00:00Z');
    const t2 = Date.parse('2026-06-15T10:00:00Z');
    const t3 = Date.parse('2026-12-23T10:00:00Z');
    const chains = [
        { chainId: 'C_OPEN', direction: 'LONG', status: 'OPEN', startTime: t3, entries: [{}], exits: [], netPnL: 0, unrealizedPnL: 16.1, returnPct: 0, unrealizedReturnPct: 0.45 },
        { chainId: 'TLTS_tp1', direction: 'SHORT', status: 'CLOSED', outcomeTag: 'TL_TP', startTime: t2, endTime: t2 + 600000, entries: [{}], exits: [{}], sl: 3600, tp: 3580, rawGrossPnL: 13.09, spreadCost: 0.59, slippageCost: 1.4, commissionTotal: 0.1, swapTotal: 1, swapNights: 1, feesTotal: 3.09, netPnL: 10, returnPct: 0.3 },
        { chainId: 'TLT_sl1', direction: 'LONG', status: 'CLOSED', outcomeTag: 'TL_SL', startTime: t1, endTime: t1 + 300000, entries: [{}], exits: [{}], netPnL: -5, returnPct: -0.15 },
        { chainId: 'TLTS_be1', direction: 'SHORT', status: 'CLOSED', outcomeTag: 'TL_BE_TP', startTime: t2, endTime: t2 + 900000, entries: [{}], exits: [{}], beTrigger: 3590, netPnL: 0, returnPct: 0 },
    ];

    assert.equal(ctv.filterChains(chains, { statusFilter: 'open' }).length, 1);
    assert.equal(ctv.filterChains(chains, { statusFilter: 'closed' }).length, 3);
    assert.equal(ctv.filterChains(chains, { statusFilter: 'tp' })[0].chain.chainId, 'TLTS_tp1');
    assert.equal(ctv.filterChains(chains, { statusFilter: 'sl' })[0].chain.chainId, 'TLT_sl1');
    assert.equal(ctv.filterChains(chains, { statusFilter: 'be' })[0].chain.chainId, 'TLTS_be1');
    assert.equal(ctv.filterChains(chains, { search: 'tp1' }).length, 1);
    assert.equal(ctv.filterChains(chains, { search: '#4' })[0].chain.chainId, 'C_OPEN');
    assert.equal(ctv.filterChains(chains, { dateMatchFn: (c) => c.startTime >= t2 && c.startTime < t3 }).length, 2);

    const tpFiltered = ctv.filterChains(chains, { statusFilter: 'tp' });
    const csvRows = ctv.buildChainsCsvRows(tpFiltered, (ms) => new Date(ms).toISOString().slice(0, 10));
    assert.equal(csvRows.length, 1);
    assert.equal(csvRows[0][1], 'TLTS_tp1');
    assert.equal(csvRows[0][4], 'TP');
    assert.equal(csvRows[0][12], '13.09'); // Trade Gross PnL
    assert.equal(csvRows[0][18], '3.09');  // Total Fees
    assert.equal(csvRows[0][19], '10.00'); // Net PnL
    assert.equal(csvRows[0][17], 1);       // Swap Nights

    const cmpRows = ctv.buildCompareCsvRows([{ status: 'DRIFT', direction: 'SHORT', tv: { chainNumber: 1, chainId: 'A', startTime: t2, endTime: t2, entries: [{}], exits: [{}], netPnL: 5 }, hl: { chainNumber: 1, chainId: 'A', startTime: t2, endTime: t2, entries: [{}], exits: [{}], netPnL: 4 }, diffs: { pnl: true } }], (ms) => new Date(ms).toISOString().slice(0, 10));
    assert.equal(cmpRows[0][0], 'DRIFT');
    assert.equal(cmpRows[0][12], 'pnl');

    // Multi-day trade (#2698: started Dec 18, closed Dec 21) -> excluded in 'start', included in 'close' & 'overlap'
    const multiDay = { startTime: Date.parse('2026-12-18T16:15:00Z'), endTime: Date.parse('2026-12-21T02:45:00Z'), status: 'CLOSED' };
    assert.equal(ctv.matchesDateBounds(multiDay, '2026-12-21', '2026-12-23', 'start'), false, 'Dec 18 start must be excluded when filtering Dec 21-23 by start');
    assert.equal(ctv.matchesDateBounds(multiDay, '2026-12-21', '2026-12-23', 'close'), true, 'Dec 21 close must be included when filtering Dec 21-23 by close');
    assert.equal(ctv.matchesDateBounds(multiDay, '2026-12-21', '2026-12-23', 'overlap'), true, 'multi-day trade must be included in active/overlap');
    const st = ctv.computeFilteredStats(ctv.filterChains(chains));
    assert.equal(st.counts.all, 4);
    assert.equal(st.counts.tp, 1);
    assert.equal(st.counts.sl, 1);
    assert.equal(st.counts.be, 1);
    assert.equal(st.closed, 3);
    assert.equal(st.wins, 1);
    assert.equal(st.net, 21.1);
});
