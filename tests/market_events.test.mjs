import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEventsMod({ fetchImpl, localStorageSet } = {}) {
    const dispatched = [];
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl, Promise,
        CustomEvent: class { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
        dispatchEvent: (e) => dispatched.push(e),
        fetch: fetchImpl || (async () => ({ ok: true, json: async () => ({ available: false, events: [] }) })),
        localStorage: {
            getItem: () => null,
            setItem: () => { if (localStorageSet) localStorageSet.push(true); throw new Error('localStorage.setItem forbidden'); },
        },
        MT5API: {
            getActiveEndpoint: () => ({ url: 'https://example-bridge.test/' }),
            getReqHeaders: () => ({ Authorization: 'Bearer dummy' }),
        },
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/market_events.js'), 'utf8'),
        ctx,
        { filename: 'market_events.js' }
    );
    return { api: ctx.TVMarketEvents, dispatched };
}

test('currenciesForSymbol matches backend MT5/FYERS/FX/Metals mapping', () => {
    const { api } = loadEventsMod();
    assert.deepEqual(Array.from(api.currenciesForSymbol('THE 5%ERS:XAUUSD')), ['USD']);
    assert.deepEqual(Array.from(api.currenciesForSymbol('EURUSD')), ['EUR', 'USD']);
    assert.deepEqual(Array.from(api.currenciesForSymbol('GBPJPY.raw')), ['GBP', 'JPY']);
    assert.deepEqual(Array.from(api.currenciesForSymbol('NSE:NIFTY50-INDEX')), ['INR', 'USD']);
    assert.deepEqual(Array.from(api.currenciesForSymbol('MCX:CRUDEOILM27JAN7600CE')), ['INR', 'USD']);
    assert.deepEqual(Array.from(api.currenciesForSymbol('DE40')), ['EUR']);
});

test('getEventsForSymbol filters ticker/all, priority, holiday, upcoming/past7d and getNextHighEvent', () => {
    const { api } = loadEventsMod();
    const now = 1_798_145_000_000;
    api._setDataForTests({
        available: true,
        source: 'MT5_NATIVE_MQL5',
        updated_utc_ms: now,
        events: [
            { id: '1', time_utc_ms: now + 3_600_000, currency: 'USD', name: 'Core PCE', type: 'indicator', importance: 'high', impact: 'na', forecast: 2.8, prev: 2.7, actual: null, unit: '%', mult: '' },
            { id: '2', time_utc_ms: now + 1_800_000, currency: 'EUR', name: 'German CPI', type: 'indicator', importance: 'high', impact: 'na', forecast: 2.1, prev: 2.0, actual: null, unit: '%', mult: '' },
            { id: '3', time_utc_ms: now + 900_000, currency: 'USD', name: 'Jobless Claims', type: 'indicator', importance: 'moderate', impact: 'na', forecast: 220, prev: 218, actual: null, unit: '', mult: 'K' },
            { id: '4', time_utc_ms: now + 86_400_000, currency: 'USD', name: 'Christmas Day', type: 'holiday', importance: 'none' },
            { id: '5', time_utc_ms: now - 2 * 86_400_000, currency: 'USD', name: 'GDP Final', type: 'indicator', importance: 'high', impact: 'pos', forecast: 2.5, prev: 2.4, actual: 2.9, unit: '%', mult: '' },
            { id: '6', time_utc_ms: now + 60 * 3_600_000, currency: 'USD', name: 'Far High', type: 'indicator', importance: 'high' },
            { id: '7', time_utc_ms: now - 10 * 86_400_000, currency: 'USD', name: 'Too Old', type: 'indicator', importance: 'high' },
        ],
    });
    assert.deepEqual(Array.from(api.getEventsForSymbol('THE 5%ERS:XAUUSD', { scope: 'ticker', priority: 'all', window: 'upcoming', nowMs: now }).map((e) => e.id)), ['3', '1', '4', '6']);
    assert.deepEqual(Array.from(api.getEventsForSymbol('THE 5%ERS:XAUUSD', { scope: 'all', priority: 'high', window: 'upcoming', nowMs: now }).map((e) => e.id)), ['2', '1', '6']);
    assert.deepEqual(Array.from(api.getEventsForSymbol('THE 5%ERS:XAUUSD', { scope: 'ticker', priority: 'holiday', window: 'upcoming', nowMs: now }).map((e) => e.id)), ['4']);
    assert.deepEqual(Array.from(api.getEventsForSymbol('THE 5%ERS:XAUUSD', { scope: 'ticker', priority: 'all', window: 'past', nowMs: now }).map((e) => e.id)), ['5']);
    assert.equal(api.getNextHighEvent('XAUUSD', now)?.id, '1');
    assert.equal(api.formatVal(220, '', 'K'), '220K');
    assert.equal(api.formatVal(2.8, '%', ''), '2.80%');
});

test('onWsRev deduplicates fetches and writes zero localStorage keys', async () => {
    let calls = 0;
    const lsWrites = [];
    const fetchUrls = [];
    const { api } = loadEventsMod({
        localStorageSet: lsWrites,
        fetchImpl: async (url) => {
            calls++;
            fetchUrls.push(url);
            return {
                ok: true,
                json: async () => ({
                    available: true,
                    source: 'MT5_NATIVE_MQL5',
                    updated_utc_ms: 1000,
                    events: [{ id: '1', time_utc_ms: 2000, currency: 'USD', name: 'NFP', type: 'indicator', importance: 'high' }],
                }),
            };
        },
    });
    await api.onWsRev(1000);
    await api.onWsRev(1000);
    await api.ensureLoaded();
    assert.equal(calls, 1);
    assert.equal(fetchUrls[0], 'https://example-bridge.test/api/calendar?limit=2000');
    await api.ensureLoaded(null, { force: true });
    assert.equal(calls, 2);
    assert.equal(fetchUrls[1], 'https://example-bridge.test/api/calendar?limit=2000&refresh=1');
    assert.ok(api.getState().checkedAt > 0);
    assert.equal(lsWrites.length, 0);
});

test('ensureLoaded backs off after errors to stop paint/fetch flicker loops', async () => {
    let calls = 0;
    const { api, dispatched } = loadEventsMod({
        fetchImpl: async () => { calls++; throw new Error('offline'); },
    });
    await api.ensureLoaded();
    await api.ensureLoaded();
    await api.ensureLoaded();
    assert.equal(calls, 1);
    assert.equal(dispatched.length, 2); // loading=true + single final completion notify
});

test('force refresh emits final notification with loading=false so spinner always stops', async () => {
    const seen = [];
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl, Promise,
        CustomEvent: class { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
        dispatchEvent: () => seen.push({ loading: ctx.TVMarketEvents.getState().loading, avail: ctx.TVMarketEvents.getState().available }),
        fetch: async () => ({ ok: true, json: async () => ({ available: true, updated_utc_ms: 5000, events: [{ id: '1', time_utc_ms: 6000, currency: 'USD', name: 'CPI', type: 'indicator', importance: 'high' }] }) }),
        MT5API: { getActiveEndpoint: () => ({ url: 'https://example-bridge.test/' }), getReqHeaders: () => ({}) },
    };
    ctx.window = ctx; ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_events.js'), 'utf8'), ctx, { filename: 'market_events.js' });
    await ctx.TVMarketEvents.ensureLoaded(null, { force: true });
    assert.equal(seen.length, 2);
    assert.equal(seen[0].loading, true);
    assert.equal(seen[1].loading, false);
    assert.equal(seen[1].avail, true);
});

test('getEventSummary counts today events/high and finds next High event within 14d', () => {
    const { api } = loadEventsMod();
    const now = Date.UTC(2026, 11, 25, 2, 0, 0); // 25 Dec 07:30 IST
    api._setDataForTests({
        available: true,
        updated_utc_ms: now,
        events: [
            { id: 'h1', time_utc_ms: Date.UTC(2026, 11, 24, 22, 0, 0), date_ymd: '2026-12-25', currency: 'USD', name: 'Christmas Day', type: 'holiday', importance: 'none' },
            { id: 'i1', time_utc_ms: Date.UTC(2026, 11, 25, 11, 30, 0), currency: 'INR', name: 'FX Reserves', type: 'indicator', importance: 'low' },
            { id: 'u1', time_utc_ms: Date.UTC(2026, 11, 30, 14, 45, 0), currency: 'USD', name: 'MNI Chicago PMI', type: 'indicator', importance: 'high' },
        ],
    });
    const sIn = api.getEventSummary('NSE:NIFTY50-INDEX', now, 'Asia/Kolkata');
    assert.equal(sIn.todayCount, 2);
    assert.equal(sIn.todayHighCount, 0);
    assert.equal(sIn.nextHigh?.id, 'u1');
    assert.equal(sIn.nextHighToday, false);
    const sUs = api.getEventSummary('THE 5%ERS:BTCUSD', now, 'Asia/Kolkata');
    assert.equal(sUs.todayCount, 1);
    assert.equal(sUs.nextHigh?.id, 'u1');
});
