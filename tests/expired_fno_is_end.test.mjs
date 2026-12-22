import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeSandbox(opts = {}) {
    const fetchCalls = [];
    const savedChunks = [];
    const ranges = opts.ranges || [];
    const allBars = opts.allBars || [];
    const sb = {
        window: {},
        location: { hostname: 'bunqi8.github.io' },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        URLSearchParams,
        URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        AbortSignal: { timeout: (ms) => ({ ms }) },
        setTimeout,
        clearTimeout,
        console,
        Date,
        fetch: async (url) => {
            fetchCalls.push(String(url));
            if (typeof opts.onFetch === 'function') return opts.onFetch(String(url));
            return { ok: true, status: 200, json: async () => ({ s: 'no_data', candles: [] }) };
        },
        TVBarCache: {
            getClearEpoch: () => 1,
            getResolutionIntervalSec: () => 86400,
            canonResolution: (r) => String(r || '').toUpperCase() === '1D' ? 'D' : String(r || '').toUpperCase(),
            readBars: async (_b, _s, _r, from, to) => ({
                bars: allBars.filter((b) => b.time >= from * 1000 && b.time <= to * 1000),
                allBars,
                ranges,
                updatedAt: Date.now()
            }),
            findUncoveredGaps: (rgs, from, to) => {
                if (!rgs.length) return [{ from, to }];
                const sorted = rgs.slice().sort((a, b) => a.start - b.start);
                if (to <= sorted[0].start) return [{ from, to }];
                if (from < sorted[0].start) return [{ from, to: sorted[0].start }];
                return [];
            },
            planGapRequests: (gaps) => gaps,
            findNextEarlierBarSec: () => 0,
            recordCallAttempt: async () => {},
            saveBars: async (_b, _s, _r, bars, meta) => {
                savedChunks.push({ bars: bars.length, meta });
            }
        },
        FyersAPI: {
            token: 'APP:TOK',
            normalizeSymbol: (s) => String(s || '').toUpperCase().trim(),
            getAccounts: () => [],
            getActiveAccount: () => null,
            getDeepHistory: async () => ({ data: [], isEnd: false, hadError: false })
        }
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_expired_fno.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_indus_history.js'), 'utf8'), sb);
    sb.FyersIndusHistory.installFyersHistoryHooks(sb.FyersAPI);
    return { sb, fetchCalls, savedChunks };
}

test('expired F&O query before contract life floor sets isEnd=true with zero network calls', async () => {
    const oct13 = Math.floor(Date.UTC(2026, 9, 13) / 1000);
    const nov26 = Math.floor(Date.UTC(2026, 10, 26) / 1000);
    const { sb, fetchCalls } = makeSandbox({
        ranges: [{ start: Math.floor(Date.UTC(2026, 7, 19) / 1000), end: nov26, isEnd: false }],
        allBars: [{ time: oct13 * 1000, open: 100, high: 110, low: 90, close: 105, volume: 10 }]
    });
    const fromSec = Math.floor(Date.UTC(2024, 0, 27) / 1000);
    const toSec = Math.floor(Date.UTC(2025, 9, 28) / 1000);
    const res = await sb.FyersAPI.getDeepHistory('MCX:GOLDM26NOV125000CE', '1D', fromSec, toSec);
    assert.equal(res.isEnd, true);
    assert.equal(res.hadError, false);
    assert.equal(res.data.length, 0);
    assert.equal(fetchCalls.length, 0);
});

test('expired F&O gap spanning contract life floor marks isEnd=true after single no_data chunk', async () => {
    const aug19 = Math.floor(Date.UTC(2026, 7, 19) / 1000);
    const nov26 = Math.floor(Date.UTC(2026, 10, 26) / 1000);
    const oct13 = Math.floor(Date.UTC(2026, 9, 13) / 1000);
    const { sb, fetchCalls } = makeSandbox({
        ranges: [{ start: aug19, end: nov26, isEnd: false }],
        allBars: [{ time: oct13 * 1000, open: 100, high: 110, low: 90, close: 105, volume: 10 }],
        onFetch: async () => ({ ok: true, status: 200, json: async () => ({ s: 'no_data', candles: [] }) })
    });
    const fromSec = Math.floor(Date.UTC(2025, 0, 21) / 1000);
    const toSec = Math.floor(Date.UTC(2026, 8, 29) / 1000);
    const res = await sb.FyersAPI.getDeepHistory('MCX:GOLDM26NOV125000CE', '1D', fromSec, toSec);
    assert.equal(fetchCalls.length, 1);
    assert.equal(res.isEnd, true);
    assert.equal(res.hadError, false);
    assert.equal(res.data.length, 0);
});

test('datafeed guards against double onHistoryCallback, expired F&O floor, and pre-1980 nextTime loops', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    assert.match(src, /let _gs = 0, _cbCalled = 0;/);
    assert.match(src, /if \(_cbCalled\) return; _cbCalled = 1;/);
    assert.match(src, /const minEp = isIndianSymbol \? 315532800 : 0;/);
    assert.match(src, /window\.FyersExpiredFno/);
    assert.match(src, /!Number\.isFinite\(nextJumpSec\) \|\| nextJumpSec <= minEp \|\| rawFrom <= minEp/);
    assert.match(src, /rawTo <= expFlr/);
});
