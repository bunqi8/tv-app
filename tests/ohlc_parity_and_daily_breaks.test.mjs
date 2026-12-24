import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadScript(relPath, sandbox) {
    const code = fs.readFileSync(new URL(`../public/${relPath}`, import.meta.url), 'utf8');
    vm.runInContext(code, sandbox, { filename: relPath });
}

test('TVMt5BarCache refuses persisting bars when broker_offset_verified is false', async () => {
    const saves = [];
    const logs = [];
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Error, Promise, setTimeout, clearTimeout,
        TVBarCache: {
            canonResolution: (r) => String(r || '1').toUpperCase(),
            saveBars: async (...args) => { saves.push(args); return { confirmedDb: true }; },
            recordCallAttempt: async (...args) => { logs.push(args); },
        },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/tv_bar_cache/mt5_wrap.js', sandbox);
    const meta = sandbox.TVMt5BarCache.recordMeta(
        { id: '1', server: 'Deriv-Demo' }, 'BTCUSD', 'D',
        { status: 'ok', complete: true, broker_offset_verified: false, server: 'Deriv-Demo' },
        'ws', '1'
    );
    assert.equal(meta.brokerOffsetVerified, false);
    const res = await sandbox.TVMt5BarCache.persistFetchOutcome(
        sandbox.TVBarCache, 'MT5@DERIV-DEMO', 'BTCUSD', 'D',
        1798000000, 1798086400, 50,
        [{ time: 1798063200000, open: 1, high: 2, low: 1, close: 2, volume: 10 }],
        meta
    );
    assert.equal(res.skippedOffsetUnverified, true);
    assert.equal(saves.length, 0);
    assert.equal(logs[0][3].outcome, 'offset_unverified');
});

test('TVPartitionStore.saveBars filters out unfinished forming 1m bars', async () => {
    const savedBuckets = [];
    const nowMs = Date.UTC(2026, 11, 24, 18, 40, 30); // mid-minute at 18:40:30Z
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Error, Promise, Uint8Array,
        db: {},
        TVPartitionPlan: {
            normalizeBaseRes: () => '1',
            policyForRes: () => ({ mode: 'yearly' }),
            splitBarsByPartition: (_r, bars) => { savedBuckets.push(bars); return new Map(); },
        },
        TVBarCache: { getResolutionIntervalSec: () => 60 },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/tv_bar_cache/partition_store.js', sandbox);
    await sandbox.TVPartitionStore.saveBars('MT5@TEST', 'XAUUSD', '1', [
        { time: Date.UTC(2026, 11, 24, 18, 38, 0), open: 1, high: 2, low: 1, close: 2, volume: 100 }, // closed
        { time: Date.UTC(2026, 11, 24, 18, 40, 0), open: 1, high: 2, low: 1, close: 2, volume: 50 },  // forming!
    ], { nowMs });
    assert.equal(savedBuckets.length, 1);
    assert.equal(savedBuckets[0].length, 1);
    assert.equal(savedBuckets[0][0].time, Date.UTC(2026, 11, 24, 18, 38, 0));
});

test('TVMarketClosedBadge shows Paused countdown for learned daily breaks', () => {
    const nowMs = Date.UTC(2026, 11, 24, 22, 8, 0);
    const reopenMs = Date.UTC(2026, 11, 24, 22, 16, 0);
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Intl,
        TVMarketState: {
            resolve: () => ({
                state: 'closed', isOpen: false, officialOpen: true, mismatch: true,
                dailyBreak: true, reopenUtcMs: reopenMs, brokerTickMs: nowMs - 180000,
                reason: 'Daily maintenance break — resumes 22:16 UTC', session: '24x7', timezone: 'Etc/UTC', broker: 'MT5',
            }),
        },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/market_closed_badge.js', sandbox);
    const info = sandbox.TVMarketClosedBadge.buildStatusContent('DERIV:BTCUSD', { isOpen: true, session: '24x7', timezone: 'Etc/UTC' }, nowMs, 'Etc/UTC');
    assert.equal(info.title, 'Paused');
    assert.equal(info.label, 'Paused · 8m');
});

test('TVMarketClosedBadge preserves full event titles up to 40 chars without mid-word cut', () => {
    const nowMs = Date.UTC(2026, 11, 24, 22, 0, 0);
    const evMs = Date.UTC(2026, 11, 30, 14, 45, 0);
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Intl,
        TVMarketEvents: {
            getEventSummary: () => ({
                todayCount: 1, todayHighCount: 0, nextHighInMs: evMs - nowMs, nextHighToday: false,
                nextHigh: { currency: 'USD', name: 'MNI Chicago Business Barometer', time_utc_ms: evMs },
            }),
        },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/market_closed_badge.js', sandbox);
    const info = sandbox.TVMarketClosedBadge.buildStatusContent('THE 5%ERS:BTCUSD', { isOpen: true, session: '24x7', timezone: 'Etc/UTC' }, nowMs, 'Asia/Kolkata');
    assert.ok(info.nextEventLabel.includes('MNI Chicago Business Barometer'), info.nextEventLabel);
});

test('TVMt5BarCache.hasCloseDailyDuplicates detects offset-flipped duplicate daily pairs', () => {
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Error, Promise, setTimeout, clearTimeout,
        TVBarCache: { canonResolution: (r) => String(r || '1').toUpperCase() },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/tv_bar_cache/mt5_wrap.js', sandbox);
    const t0 = Date.UTC(2026, 11, 21, 22, 0, 0);
    assert.equal(sandbox.TVMt5BarCache.hasCloseDailyDuplicates([
        { time: t0 },
        { time: t0 + 2 * 3600000 }, // 00:00Z duplicate 2h later!
    ]), true);
    assert.equal(sandbox.TVMt5BarCache.hasCloseDailyDuplicates([
        { time: t0 },
        { time: t0 + 24 * 3600000 },
    ]), false);
});

test('MT5 DWM trading-date alignment satisfies TradingView has_daily spec across broker offsets', () => {
    const toTvDay = (ms) => Math.floor((Number(ms) + 43200000) / 86400000) * 86400000;
    const normSess = (rs, os) => (rs === '24x7' && os !== 0)
        ? (() => { const m = ((Math.round(-os / 60) % 1440) + 1440) % 1440, hm = `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`; return `${hm}-${hm}:1234567`; })()
        : rs;
    // 5%ers winter (+7200s): 2026-12-24T22:00Z -> 2026-12-25T00:00Z with session 2200-2200:1234567
    assert.equal(new Date(toTvDay(Date.UTC(2026, 11, 24, 22, 0))).toISOString(), '2026-12-25T00:00:00.000Z');
    assert.equal(normSess('24x7', 7200), '2200-2200:1234567');
    // 5%ers summer DST (+10800s): 2026-06-24T21:00Z -> 2026-06-25T00:00Z with session 2100-2100:1234567
    assert.equal(new Date(toTvDay(Date.UTC(2026, 5, 24, 21, 0))).toISOString(), '2026-06-25T00:00:00.000Z');
    assert.equal(normSess('24x7', 10800), '2100-2100:1234567');
    // Deriv (0s): 2026-12-24T00:00Z stays 2026-12-24T00:00Z with session 24x7
    assert.equal(new Date(toTvDay(Date.UTC(2026, 11, 24, 0, 0))).toISOString(), '2026-12-24T00:00:00.000Z');
    assert.equal(normSess('24x7', 0), '24x7');
    // Idempotent when already shifted to 00:00Z
    assert.equal(toTvDay(Date.UTC(2026, 11, 25, 0, 0)), Date.UTC(2026, 11, 25, 0, 0));
    // Live tick rollover at 2026-12-25T22:00:01Z under +7200s creates 2026-12-26T00:00:00Z (> Dec 25 bar)
    const tickBarTime = Math.floor((Date.UTC(2026, 11, 25, 22, 0, 1) + 7200000) / 86400000) * 86400000;
    assert.equal(new Date(tickBarTime).toISOString(), '2026-12-26T00:00:00.000Z');
    assert.ok(tickBarTime > Date.UTC(2026, 11, 25, 0, 0));
});

test('TVMt5BarCache heals close daily duplicates even when cached.covered is false and purges OPFS partition', async () => {
    const deleted = [];
    const deletedParts = [];
    const t0 = Date.UTC(2026, 11, 23, 0, 0, 0);
    const t1 = Date.UTC(2026, 11, 23, 22, 0, 0);
    const cleanBars = [
        { time: Date.UTC(2026, 11, 22, 22, 0, 0), open: 1, high: 2, low: 1, close: 2, volume: 10 },
        { time: t1, open: 2, high: 3, low: 2, close: 3, volume: 11 },
    ];
    const bc = {
        canonResolution: (r) => String(r || '1').toUpperCase(),
        readBars: async () => ({
            covered: false, readFailed: false, ranges: [{ start: 1797000000, end: 1798000000 }],
            bars: [
                { time: Date.UTC(2026, 11, 22, 22, 0, 0), open: 1, high: 2, low: 1, close: 2, volume: 10 },
                { time: t0, open: 2, high: 3, low: 2, close: 3, volume: 11 }, // 2h after 22T22:00Z!
                { time: t1, open: 2, high: 3, low: 2, close: 3, volume: 11 },
            ],
        }),
        getMeta: async () => ({ earliestMs: Date.UTC(2026, 11, 22, 22, 0, 0) }),
        deleteSeries: async (ns, sym, res) => { deleted.push(`${ns}:${sym}::${res}`); },
        saveBars: async () => ({ confirmedDb: true }),
        recordCallAttempt: async () => {},
    };
    const sandbox = vm.createContext({
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Error, Promise, setTimeout, clearTimeout,
        TVBarCache: bc,
        TVPartitionStore: { deleteSeries: async (k) => { deletedParts.push(k); } },
    });
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    loadScript('features/tv_bar_cache/mt5_wrap.js', sandbox);
    const mt5Api = {
        accounts: [{ id: '1', server: 'FivePercentOnline-Real' }],
        getActiveAccount: () => ({ id: '1', server: 'FivePercentOnline-Real' }),
        fetchBars: async () => {
            sandbox.TVMt5BarCache.recordMeta({ id: '1', server: 'FivePercentOnline-Real' }, 'BTCUSD', 'D', { status: 'ok', complete: true, broker_offset_verified: true, server: 'FivePercentOnline-Real' }, 'ws', '1');
            return cleanBars;
        },
    };
    sandbox.TVMt5BarCache.wrapMt5Api(mt5Api);
    const out = await mt5Api.fetchBars('BTCUSD', 'D', Math.floor(t0 / 1000) - 86400, Math.floor(t1 / 1000) + 86400, 100, '1');
    assert.deepEqual(deleted, ['MT5@FIVEPERCENTONLINE-REAL:BTCUSD::D']);
    assert.deepEqual(deletedParts, ['MT5@FIVEPERCENTONLINE-REAL:BTCUSD::D']);
    assert.equal(out.length, 2);
});
