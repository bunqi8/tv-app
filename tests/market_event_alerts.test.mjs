import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadAlertsMod() {
    const ls = new Map();
    let lsWrites = 0;
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl, Promise,
        setTimeout: () => 1, clearTimeout: () => {},
        localStorage: {
            getItem: (k) => ls.has(k) ? ls.get(k) : null,
            setItem: (k, v) => { lsWrites++; ls.set(k, String(v)); },
        },
        TVMarketEvents: {
            currenciesForSymbol: (s) => String(s).includes('NIFTY') ? ['INR', 'USD'] : ['USD'],
            formatVal: (v, unit, mult) => `${v}${mult || ''}${unit === '%' ? '%' : ''}`,
        },
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/market_event_alerts.js'), 'utf8'),
        ctx,
        { filename: 'market_event_alerts.js' }
    );
    return { api: ctx.TVMarketEventAlerts, getLsWrites: () => lsWrites };
}

test('evaluateAlerts fires tightest milestone, skips missed stages, clusters simultaneous events and dedups', () => {
    const { api } = loadAlertsMod();
    const t0 = 1_798_500_000_000;
    const evs = [
        { id: '1', time_utc_ms: t0 + 14 * 60000, currency: 'USD', name: 'Core PCE', type: 'indicator', importance: 'high', forecast: 2.8, prev: 2.7, unit: '%' },
        { id: '2', time_utc_ms: t0 + 4 * 60000, currency: 'USD', name: 'GDP q/q', type: 'indicator', importance: 'high', forecast: 2.4, prev: 2.2, unit: '%' },
        { id: '3', time_utc_ms: t0 + 4 * 60000, currency: 'USD', name: 'GDP Sales q/q', type: 'indicator', importance: 'high' },
        { id: '4', time_utc_ms: t0 + 4 * 60000, currency: 'USD', name: 'Initial Jobless Claims', type: 'indicator', importance: 'high' },
        { id: '5', time_utc_ms: t0 + 4 * 60000, currency: 'EUR', name: 'German CPI', type: 'indicator', importance: 'high' },
        { id: '6', time_utc_ms: t0 + 2 * 60000, currency: 'USD', name: 'Low Noise', type: 'indicator', importance: 'low' },
        { id: '7', time_utc_ms: t0 + 60000, currency: 'USD', name: 'Bank Holiday', type: 'holiday', importance: 'high' },
    ];
    const fired = new Set();
    const r1 = api.evaluateAlerts(evs, 'XAUUSD', t0, { enabled: true, scope: 'ticker', stages: [15, 5, 1] }, fired);
    assert.equal(r1.toFire.length, 2);
    // Cluster of 3 USD events at +4m hits stage 5 (skips 15m retroactively!), excludes EUR, Low, and Holiday
    assert.equal(r1.toFire[0].stage, 5);
    assert.equal(r1.toFire[0].severity, 'warn');
    assert.equal(r1.toFire[0].events.length, 3);
    assert.equal(r1.toFire[0].title, '3 High USD events');
    assert.match(r1.toFire[0].subtitle, /\+1 more/);
    // Single Core PCE at +14m hits stage 15
    assert.equal(r1.toFire[1].stage, 15);
    assert.equal(r1.toFire[1].severity, 'info');
    assert.equal(r1.toFire[1].title, 'USD · Core PCE');
    assert.match(r1.toFire[1].subtitle, /Fcst 2\.8%/);

    // Dedup check
    for (const a of r1.toFire) fired.add(a.key);
    const r2 = api.evaluateAlerts(evs, 'XAUUSD', t0, { enabled: true, scope: 'ticker', stages: [15, 5, 1] }, fired);
    assert.equal(r2.toFire.length, 0);

    // Same cluster advances into stage 1 (crit) at +45s
    const r3 = api.evaluateAlerts(evs, 'XAUUSD', t0 + 3 * 60000 + 15000, { enabled: true, scope: 'ticker', stages: [15, 5, 1] }, fired);
    assert.equal(r3.toFire.length, 1);
    assert.equal(r3.toFire[0].stage, 1);
    assert.equal(r3.toFire[0].severity, 'crit');
});

test('getUpcomingAlertChip shows compact countdown within 30m and hides outside window', () => {
    const { api } = loadAlertsMod();
    const now = 1_798_500_000_000;
    const evs = [{ id: '1', time_utc_ms: now + 14 * 60000, currency: 'USD', name: 'NFP', type: 'indicator', importance: 'high' }];
    assert.equal(api.getUpcomingAlertChip(evs, 'XAUUSD', now - 20 * 60000, { enabled: true, scope: 'ticker' }), null);
    const c15 = api.getUpcomingAlertChip(evs, 'XAUUSD', now, { enabled: true, scope: 'ticker' });
    assert.equal(c15.text, 'USD 14m');
    assert.equal(c15.severity, 'info');
    const c1 = api.getUpcomingAlertChip(evs, 'XAUUSD', now + 13 * 60000 + 20000, { enabled: true, scope: 'ticker' });
    assert.equal(c1.text, 'USD 40s');
    assert.equal(c1.severity, 'crit');
    const cNow = api.getUpcomingAlertChip(evs, 'XAUUSD', now + 14 * 60000 + 10000, { enabled: true, scope: 'ticker' });
    assert.equal(cNow.text, 'USD NOW');
    assert.equal(api.getUpcomingAlertChip(evs, 'XAUUSD', now + 17 * 60000, { enabled: true, scope: 'ticker' }), null);
});

test('alert config only writes localStorage on explicit setConfig, never on evaluate/chip', () => {
    const { api, getLsWrites } = loadAlertsMod();
    assert.equal(getLsWrites(), 0);
    api.getConfig();
    api.evaluateAlerts([], 'XAUUSD', Date.now(), api.getConfig(), new Set());
    assert.equal(getLsWrites(), 0);
    api.setConfig({ sound: false });
    assert.equal(getLsWrites(), 1);
    assert.equal(api.getConfig().sound, false);
});

test('storage event syncs cfg and fired keys across open tabs live', () => {
    const listeners = {};
    const ls = new Map();
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl, Promise,
        setTimeout: () => 1, clearTimeout: () => {},
        CustomEvent: class { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
        dispatchEvent: () => {},
        addEventListener: (k, fn) => { listeners[k] = fn; },
        removeEventListener: (k) => { delete listeners[k]; },
        localStorage: { getItem: (k) => ls.has(k) ? ls.get(k) : null, setItem: (k, v) => ls.set(k, String(v)) },
        TVMarketEvents: { getState: () => ({ available: false }), getRawEvents: () => [], currenciesForSymbol: () => ['USD'] },
    };
    ctx.window = ctx; ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_event_alerts.js'), 'utf8'), ctx, { filename: 'market_event_alerts.js' });
    const api = ctx.TVMarketEventAlerts;
    api.install();
    ls.set('tv_ev_alerts_cfg', JSON.stringify({ enabled: false, sound: false, scope: 'all', stages: [30, 5] }));
    listeners.storage({ key: 'tv_ev_alerts_cfg', newValue: ls.get('tv_ev_alerts_cfg') });
    assert.equal(api.getConfig().enabled, false);
    assert.equal(api.getConfig().scope, 'all');
    assert.deepEqual(Array.from(api.getConfig().stages), [30, 5]);
});
