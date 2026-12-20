import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

test('mt5_wrap skips 4.7M-bar Parquet read and defers persist when liveGap/bypassCacheRead is set', async () => {
    const src = fs.readFileSync(path.resolve('public/features/tv_bar_cache/mt5_wrap.js'), 'utf8');
    let readCalls = 0;
    let saveCalls = 0;
    let origCalls = 0;
    const sampleBars = [{ time: 1797785400000, open: 46550, high: 46610, low: 46535, close: 46605, volume: 464 }];
    const mt5Api = {
        accounts: [{ id: '1', server: 'Deriv-Demo' }],
        getActiveAccount: () => ({ id: '1', server: 'Deriv-Demo' }),
        fetchBars: async () => { origCalls++; return sampleBars; },
    };
    const sb = {
        console,
        Date,
        Math,
        Number,
        String,
        Array,
        Map,
        Set,
        Promise,
        setTimeout: (fn) => { setImmediate(fn); return 1; },
        clearTimeout: () => {},
        TVBarCache: {
            readBars: async () => { readCalls++; throw new Error('must NOT read huge Parquet on liveGap'); },
            saveBars: async () => { saveCalls++; },
            getResolutionIntervalSec: () => 60,
            findUncoveredGaps: () => [],
            makeSeriesKey: (ns, s, r) => `${ns}:${s}::${r}`,
        },
        MT5API: mt5Api,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb, { filename: 'mt5_wrap.js' });

    const out = await mt5Api.fetchBars('BTCUSD', '1', 1797767881, 1797785540, 310, '1', {
        liveGap: true, bypassCacheRead: true, deferPersist: true, bypassBackoff: true,
    });
    assert.equal(out.length, 1);
    assert.equal(origCalls, 1);
    assert.equal(readCalls, 0, 'liveGap must bypass slow Parquet readBars');
    assert.equal(saveCalls, 0, 'liveGap must NOT block caller on synchronous saveBars');
});

test('datafeed.js guards live gap backfill with liveGap bypass, timeout fallback to _tvOrigFetchBars, and retry cooldown', () => {
    const dfSrc = fs.readFileSync(path.resolve('public/datafeed.js'), 'utf8');
    assert.ok(dfSrc.includes('liveGap: true, bypassCacheRead: true, deferPersist: true, bypassBackoff: true'), 'datafeed gap backfill must bypass cache read & defer persist');
    assert.ok(dfSrc.includes('rawFetch !== window.MT5API.fetchBars'), 'datafeed must fall back directly to _tvOrigFetchBars if wrapped fetchBars stalls');
    assert.ok(dfSrc.includes('lastGapFailAt'), 'datafeed must retry after cooldown instead of latching lastGapAttemptSig forever');
});
