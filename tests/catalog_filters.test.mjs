import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CF = require('../public/features/cache_manager/catalog_filters.js');

const SAMPLE = [
    { key: 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::1', broker: 'MT5@FIVEPERCENTONLINE-REAL', friendlyBroker: '5%ers Real', symbol: 'BTCUSD', res: '1', totalBytes: 38000000, totalBars: 2573000, internalGaps: [], failedSpans: [], updatedAt: 300 },
    { key: 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::D', broker: 'MT5@FIVEPERCENTONLINE-REAL', friendlyBroker: '5%ers Real', symbol: 'BTCUSD', res: 'D', totalBytes: 103000, totalBars: 4446, internalGaps: [], failedSpans: [], updatedAt: 200 },
    { key: 'MT5@DERIV-DEMO:BTCUSD::1', broker: 'MT5@DERIV-DEMO', friendlyBroker: 'Deriv Demo', symbol: 'BTCUSD', res: '1', totalBytes: 80000000, totalBars: 4800000, internalGaps: [{ from: 1, to: 2 }], failedSpans: [], updatedAt: 250 },
    { key: 'FYERS:NSE:NIFTY50-INDEX::1', broker: 'FYERS', friendlyBroker: 'Fyers', symbol: 'NSE:NIFTY50-INDEX', res: '1', totalBytes: 2900000, totalBars: 186000, internalGaps: [], failedSpans: [], updatedAt: 400 },
    { key: 'FYERS:NSE:NIFTY50-INDEX::5S', broker: 'FYERS', friendlyBroker: 'Fyers', symbol: 'NSE:NIFTY50-INDEX', res: '5S', totalBytes: 1500000, totalBars: 91000, internalGaps: [], failedSpans: [], updatedAt: 350 },
];

test('catalog_filters groups duplicate server/TF entries into 1 row per ticker', () => {
    const groups = CF.groupItemsBySymbol(SAMPLE, { bareSymbol: 'NIFTY50-INDEX', fullSymbol: 'NSE:NIFTY50-INDEX' });
    assert.equal(groups.length, 2);
    assert.equal(groups[0].displaySym, 'NIFTY50-INDEX', 'active chart ticker sorts first');
    const btc = groups.find((g) => g.displaySym === 'BTCUSD');
    assert.equal(btc.entries.length, 3);
    assert.deepEqual(btc.servers, ['5%ers Real', 'Deriv Demo']);
    assert.deepEqual(btc.tfs, ['1', 'D']);
    assert.equal(btc.gapCount, 1);
    assert.equal(btc.totalBytes, 118103000);
});

test('catalog_filters supports None, All, One, and Many selections independently', () => {
    const opts = CF.extractFilterOptions(SAMPLE);
    assert.deepEqual(opts.brokers, ['MT5', 'FYERS']);
    assert.deepEqual(opts.tfs, ['5S', '1', 'D']);

    // All (default)
    const allFs = CF.ensureFilterState(null, opts);
    assert.equal(CF.applyFilters(SAMPLE, allFs, null, '').length, 5);

    // None on servers -> 0 matches
    const noneSrv = CF.ensureFilterState({ servers: [], serversTouched: true }, opts);
    assert.equal(CF.applyFilters(SAMPLE, noneSrv, null, '').length, 0);

    // One broker + One TF (5S)
    const oneMt5 = CF.ensureFilterState({ brokers: ['MT5'], brokersTouched: true, tfs: ['5S'], tfsTouched: true }, opts);
    assert.equal(CF.applyFilters(SAMPLE, oneMt5, null, '').length, 0);

    const oneFyers5s = CF.ensureFilterState({ brokers: ['FYERS'], brokersTouched: true, tfs: ['5S'], tfsTouched: true }, opts);
    assert.equal(CF.applyFilters(SAMPLE, oneFyers5s, null, '').length, 1);

    // Many servers (2) + Issues status only
    const issuesOnly = CF.ensureFilterState({ servers: ['5%ers Real', 'Deriv Demo'], serversTouched: true, statuses: ['issues'], statusesTouched: true }, opts);
    const hit = CF.applyFilters(SAMPLE, issuesOnly, null, '');
    assert.equal(hit.length, 1);
    assert.equal(hit[0].key, 'MT5@DERIV-DEMO:BTCUSD::1');
});

test('renderMultiFilterBarHtml displays None/All/single/count labels cleanly', () => {
    const opts = CF.extractFilterOptions(SAMPLE);
    const fs = CF.ensureFilterState({ brokers: ['MT5'], brokersTouched: true, servers: [], serversTouched: true, openMenu: 'servers' }, opts);
    const html = CF.renderMultiFilterBarHtml(opts, fs, true);
    assert.ok(html.includes('Broker: <b>MT5</b>'));
    assert.ok(html.includes('Server: <b>None</b>'));
    assert.ok(html.includes('data-cm-ms-all="servers"') && html.includes('data-cm-ms-none="servers"'));
    assert.ok(html.includes('tv-cm-only-chart'));
});
