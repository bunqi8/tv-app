import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadLiveGapHeal() {
    const src = fs.readFileSync(path.resolve('public/features/live_gap_heal.js'), 'utf8');
    const sb = {
        console,
        Date,
        Math,
        Number,
        String,
        Array,
        Object,
        Boolean,
        Map,
        Set,
        Promise,
        parseInt,
        isNaN,
        setTimeout,
        clearTimeout,
        _barsCache: {},
        _tvLastBar: {},
        _tvMaxChartTime: {},
        _tvPendingTailStitch: {},
        _tvGetBarsInFlight: 0,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb, { filename: 'live_gap_heal.js' });
    return sb;
}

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
        console, Date, Math, Number, String, Array, Map, Set, Promise,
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
    assert.ok(dfSrc.includes('TVLiveGapHeal?.consumeForceFresh'), 'datafeed must bypass _barsCache fast path after gap-heal reset');
});

test('healLiveGap blocks floating 18:09Z jump on failed fetch and repairs 17:59Z inclusively on recovery', async () => {
    const sb = loadLiveGapHeal();
    const T_1759 = 1798048740000;
    const T_1800 = 1798048800000;
    const T_1805 = 1798049100000;
    const T_1809 = 1798049340000;
    const dispatched = [];
    const seenFrom = [];
    let failOnce = true;

    const mt5Api = {
        refreshActiveChart: () => {},
        fetchBars: async (_sym, _res, fromSec, _toSec, _cnt, _acc, opts) => {
            seenFrom.push({ fromSec, wsTimeoutMs: opts.wsTimeoutMs, httpTimeoutMs: opts.httpTimeoutMs });
            if (failOnce) {
                failOnce = false;
                return [];
            }
            return [
                { time: T_1759, open: 3610.02, high: 3610.83, low: 3608.94, close: 3609.99, volume: 1024 },
                { time: T_1800, open: 3609.98, high: 3610.72, low: 3607.83, close: 3609.09, volume: 1227 },
                { time: T_1805, open: 3605.09, high: 3605.20, low: 3603.66, close: 3603.66, volume: 1095 },
                { time: T_1809, open: 3602.78, high: 3603.60, low: 3602.47, close: 3602.49, volume: 880 },
            ];
        },
    };

    const failRes = await sb.TVLiveGapHeal.healLiveGap({
        mt5Api, symbol: 'XAUUSD', resolution: '1', accountId: 'acc1',
        unifiedKey: 'XAUUSD_1', cacheKey: 'MT5_acc1_XAUUSD_1',
        minReplayTime: T_1759, targetBarTime: T_1809, tfMs: 60000,
        dispatchBar: (b) => dispatched.push(b),
        setLastBar: (lb) => { sb._tvLastBar.XAUUSD_1 = lb; },
        getChart: () => null, chartRes: '5',
    });

    assert.equal(failRes.abortLiveJump, true, 'must block floating 18:09Z jump when backfill fails');
    assert.equal(failRes.failed, true);
    assert.equal(dispatched.length, 0);
    assert.equal(sb.TVLiveGapHeal.hasPending('XAUUSD', '1'), true);
    assert.equal(seenFrom[0].fromSec, Math.floor(T_1759 / 1000), 'must query 17:59Z inclusively (no +1 skip)');
    assert.equal(seenFrom[0].wsTimeoutMs, 2500, 'must fall back from stalled WS to HTTP quickly');

    const okRes = await sb.TVLiveGapHeal.healLiveGap({
        mt5Api, symbol: 'XAUUSD', resolution: '1', accountId: 'acc1',
        unifiedKey: 'XAUUSD_1', cacheKey: 'MT5_acc1_XAUUSD_1',
        minReplayTime: T_1759, targetBarTime: T_1809, tfMs: 60000,
        dispatchBar: (b) => dispatched.push(b),
        setLastBar: (lb) => { sb._tvLastBar.XAUUSD_1 = lb; },
        getChart: () => null, chartRes: '5',
    });

    assert.equal(okRes.healedCount, 4);
    assert.equal(okRes.abortLiveJump, true, 'must not overwrite authoritative 18:09Z bar with partial tick');
    assert.equal(sb.TVLiveGapHeal.hasPending('XAUUSD', '1'), false);
    assert.equal(dispatched[0].time, T_1759);
    assert.equal(dispatched[0].volume, 1024, 'must repair truncated 17:59Z volume with server value');
    assert.equal(dispatched[3].time, T_1809);
});

test('healLiveGap allows live target bar to open when server returned up through prior minute', async () => {
    const sb = loadLiveGapHeal();
    const T_1759 = 1798048740000;
    const T_1808 = 1798049280000;
    const T_1809 = 1798049340000;
    const dispatched = [];
    const res = await sb.TVLiveGapHeal.healLiveGap({
        mt5Api: {
            fetchBars: async () => [
                { time: T_1759, open: 3610.02, high: 3610.83, low: 3608.94, close: 3609.99, volume: 1024 },
                { time: T_1808, open: 3602.74, high: 3603.45, low: 3602.31, close: 3602.77, volume: 851 },
            ],
        },
        symbol: 'XAUUSD', resolution: '1', accountId: 'acc1',
        unifiedKey: 'XAUUSD_1', cacheKey: 'MT5_acc1_XAUUSD_1',
        minReplayTime: T_1759, targetBarTime: T_1809, tfMs: 60000,
        dispatchBar: (b) => dispatched.push(b),
        setLastBar: () => {},
        getChart: () => null, chartRes: '5',
    });
    assert.equal(res.healedCount, 2);
    assert.equal(res.abortLiveJump, false, 'targetBarTime missing from server history should open cleanly on live tick');
});

test('shouldResetOnRefresh detects missing 18:00Z bar on wake, clears caches on reset, and dedupes real breaks', () => {
    const sb = loadLiveGapHeal();
    let resets = 0;
    const barTimes = [1798048200, 1798048500, 1798049100, 1798049400]; // missing 1798048800 (18:00Z)
    const chart = {
        resetData: () => { resets++; },
        _chartWidget: {
            model: () => ({
                mainSeries: () => ({
                    bars: () => ({
                        each: (cb) => { barTimes.forEach((t, i) => cb(i, [t, 3600, 3601, 3599, 3600, 100])); },
                    }),
                }),
            }),
        },
    };
    sb._barsCache['MT5_XAUUSD_1'] = [{ time: 1798049400000 }];
    sb._tvLastBar['XAUUSD_1'] = { time: 1798049400000 };
    sb._tvMaxChartTime['XAUUSD_1'] = 1798049400000;

    const d1 = sb.TVLiveGapHeal.shouldResetOnRefresh(chart, 'XAUUSD', '5', sb._tvLastBar.XAUUSD_1, { afterWake: true, activeRes: '1' }, 1798049500 * 1000);
    assert.equal(d1.reset, true);
    assert.equal(d1.reason, 'wake_tail_gap');

    const didReset = sb.TVLiveGapHeal.triggerFreshReset(chart, 'XAUUSD', '5', '1', { sig: d1.sig });
    assert.equal(didReset, true);
    assert.equal(resets, 1);
    assert.equal(sb._barsCache['MT5_XAUUSD_1'], undefined);
    assert.equal(sb._tvLastBar['XAUUSD_1'], undefined);
    assert.equal(sb._tvMaxChartTime['XAUUSD_1'], undefined);
    assert.equal(sb.TVLiveGapHeal.consumeForceFresh('MT5_XAUUSD_1', 'THE 5%ERS:XAUUSD', '1'), true);
    assert.equal(sb.TVLiveGapHeal.consumeForceFresh('MT5_XAUUSD_1', 'THE 5%ERS:XAUUSD', '1'), false, 'force-fresh flag must be one-shot');

    // If the exact same gap still exists after server redraw (genuine rollover/session break), never loop!
    const d2 = sb.TVLiveGapHeal.shouldResetOnRefresh(chart, 'XAUUSD', '5', null, { afterWake: true, activeRes: '1' }, 1798049500 * 1000);
    assert.equal(d2.reset, false);
});

test('mt5_api.js respects wsTimeoutMs and httpTimeoutMs for fast gap fallback', () => {
    const src = fs.readFileSync(path.resolve('public/mt5_api.js'), 'utf8');
    assert.ok(src.includes('opts?.wsTimeoutMs'), 'fetchBars must accept wsTimeoutMs');
    assert.ok(src.includes('opts?.httpTimeoutMs'), 'fetchBars must accept httpTimeoutMs');
    assert.ok(src.includes('TVLiveGapHeal?.maybeHealOnRefresh'), 'refreshActiveChart must delegate gap check to TVLiveGapHeal');
});
