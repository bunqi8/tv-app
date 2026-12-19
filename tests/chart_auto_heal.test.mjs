import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadAppSandbox(extra = {}) {
    const store = new Map();
    const listeners = new Map();
    const timers = new Set();
    const intervals = [];
    const ls = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
    };
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.readyState = FakeWebSocket.CONNECTING;
        }
        send() {}
        close() { this.readyState = FakeWebSocket.CLOSED; }
    }
    FakeWebSocket.CONNECTING = 0;
    FakeWebSocket.OPEN = 1;
    FakeWebSocket.CLOSING = 2;
    FakeWebSocket.CLOSED = 3;

    const trackedSetTimeout = (fn, ms, ...args) => {
        const id = setTimeout(() => {
            timers.delete(id);
            fn(...args);
        }, ms);
        timers.add(id);
        return id;
    };
    const trackedClearTimeout = (id) => {
        timers.delete(id);
        clearTimeout(id);
    };

    const sb = {
        window: null,
        localStorage: ls,
        sessionStorage: ls,
        WebSocket: FakeWebSocket,
        document: {
            addEventListener: () => {},
            visibilityState: 'visible',
            hidden: false,
        },
        navigator: { onLine: true },
        addEventListener: (ev, cb) => {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(cb);
        },
        removeEventListener: (ev, cb) => { listeners.get(ev)?.delete(cb); },
        dispatchEvent: (ev) => {
            const name = ev && ev.type ? ev.type : String(ev);
            for (const cb of [...(listeners.get(name) || [])]) {
                try { cb(ev); } catch (_) {}
            }
        },
        CustomEvent: function CustomEvent(type, init) {
            this.type = type;
            this.detail = init?.detail;
        },
        console,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        setInterval: (fn, ms) => {
            intervals.push({ fn, ms });
            return intervals.length;
        },
        clearInterval: () => {},
        URL,
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        ...extra,
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_tunnel_guard.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const cleanup = () => {
        sb.window.TVMt5TunnelGuard?.stopChartAutoHeal?.();
        for (const id of [...timers]) clearTimeout(id);
        timers.clear();
    };
    return { sb, listeners, store, intervals, cleanup };
}

test('whenAccountsReady and fetchBars wait for boot sync instead of returning 0 bars from cached offline accounts', async (t) => {
    let barsFetchCount = 0;
    const epUrl = 'https://your-live-bridge.trycloudflare.com/gw_boot_ok';
    const ctx = loadAppSandbox({
        fetch: async (url) => {
            const u = String(url);
            if (u.startsWith('https://cloudflare-dns.com/')) {
                return { ok: true, status: 200, json: async () => ({ Status: 0, Answer: [{ data: '198.51.100.1' }] }) };
            }
            if (u.includes('/api/accounts')) {
                await new Promise(r => setTimeout(r, 80));
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        accounts: [{ id: 'acc1', login: 202905108, server: 'Deriv-Demo', is_connected: true, balance: 12877.9 }],
                        active_account_id: 'acc1',
                    }),
                };
            }
            if (u.includes('/api/bars')) {
                barsFetchCount++;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        bars: [
                            { time: 1700000000000, open: 3650, high: 3655, low: 3648, close: 3654, volume: 12 },
                            { time: 1700000300000, open: 3654, high: 3659, low: 3652, close: 3658, volume: 19 },
                        ],
                    }),
                };
            }
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    t.after(ctx.cleanup);

    const api = ctx.sb.window.MT5API;
    api.endpoints = [{ id: 'ep1', name: 'oracle', url: epUrl, enabled: true, status: 'offline', apiKey: 'k1234' }];
    api.activeEndpointId = 'ep1';
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', is_connected: false, balance: 12877.9 }];
    api.activeAccountId = 'acc1';
    api._bootGistGateSettled = true;
    api._secretsDecrypted = true;
    api._initialSyncCompleted = false;

    const syncP = api.syncAccounts(true);
    await api.whenAccountsReady(1500);
    assert.equal(api.endpoints[0].status, 'online');

    const bars = await api.fetchBars('XAUUSD', '5', null, null, 500, 'acc1', { fastBoot: true });
    assert.equal(barsFetchCount, 1);
    assert.equal(bars.length, 2);
    await syncP;
});

test('refreshActiveChart and TVMt5TunnelGuard auto-heal empty white chart even when _tvLastBar was poisoned by live ticks', async (t) => {
    const ctx = loadAppSandbox();
    t.after(ctx.cleanup);
    const { sb } = ctx;
    const api = sb.window.MT5API;
    const g = sb.window.TVMt5TunnelGuard;
    await api._bootGistGatePromise?.catch?.(() => {});
    await api._activeSyncPromise?.catch?.(() => {});

    api.endpoints = [{ id: 'ep1', name: 'oracle', url: 'https://your-live-bridge.trycloudflare.com/gw_1', enabled: true, status: 'online', apiKey: 'k1234' }];
    api.activeEndpointId = 'ep1';
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', is_connected: true, balance: 12877.9 }];
    api.activeAccountId = 'acc1';
    api.isConnected = true;

    let renderedBarCount = 0;
    let setSymbolCalls = 0;
    let resetCacheCalls = 0;
    const fakeChart = {
        symbol: () => 'DERIV:XAUUSD',
        resolution: () => '5',
        setSymbol: (_sym, cb) => { setSymbolCalls++; if (cb) cb(); },
        resetData: () => {},
        _chartWidget: {
            model: () => ({
                mainSeries: () => ({
                    bars: () => ({ size: () => renderedBarCount }),
                }),
            }),
        },
    };
    sb.window.__tvChartReady = true;
    sb.window._tvGetBarsInFlight = 0;
    sb.window.tvWidget = {
        activeChart: () => fakeChart,
        resetCache: () => { resetCacheCalls++; },
    };

    sb.window._tvLastBar = { XAUUSD_5: { time: Date.now(), open: 3658, high: 3658, low: 3658, close: 3658, volume: 1 } };

    const deferred = g.shouldDeferEmptySeriesTick(api, { name: 'DERIV:XAUUSD' }, '5');
    assert.equal(deferred, true);
    assert.ok(setSymbolCalls >= 1);
    assert.ok(resetCacheCalls >= 1);
    assert.equal(sb.window._tvLastBar.XAUUSD_5, undefined);

    sb.window._tvLastBar.XAUUSD_5 = { time: Date.now(), open: 3658, high: 3658, low: 3658, close: 3658, volume: 1 };
    const prevCalls = setSymbolCalls;
    await api.refreshActiveChart(false, { bypassCooldown: true });
    assert.ok(setSymbolCalls > prevCalls);

    renderedBarCount = 200;
    const deferWhenHealthy = g.shouldDeferEmptySeriesTick(api, { name: 'DERIV:XAUUSD' }, '5');
    assert.equal(deferWhenHealthy, false);
});

test('refreshActiveChart defers recovery until tv:chartReady when bridge connects early during chart mount', async (t) => {
    const ctx = loadAppSandbox();
    t.after(ctx.cleanup);
    const { sb } = ctx;
    const api = sb.window.MT5API;
    await api._bootGistGatePromise?.catch?.(() => {});
    await api._activeSyncPromise?.catch?.(() => {});

    api.endpoints = [{ id: 'ep1', name: 'oracle', url: 'https://your-live-bridge.trycloudflare.com/gw_1', enabled: true, status: 'online', apiKey: 'k1234' }];
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', is_connected: true }];
    api.activeAccountId = 'acc1';
    api.isConnected = true;

    let recovered = 0;
    const fakeChart = {
        symbol: () => 'DERIV:XAUUSD',
        resolution: () => '5',
        setSymbol: () => { recovered++; },
        resetData: () => {},
        _chartWidget: { model: () => ({ mainSeries: () => ({ bars: () => ({ size: () => 0 }) }) }) },
    };
    sb.window.__tvChartReady = false;
    sb.window.tvWidget = { activeChart: () => fakeChart, resetCache: () => {} };

    await api.refreshActiveChart(false, { bypassCooldown: true });
    assert.equal(recovered, 0);

    sb.window.__tvChartReady = true;
    sb.window.dispatchEvent(new sb.window.CustomEvent('tv:chartReady'));
    assert.ok(recovered >= 1);
});

test('startFallbackTickPolling stops spamming dead tunnel URLs and triggers fast recovery after 2 failures', async (t) => {
    let tickHits = 0;
    let fastRecoverCalls = 0;
    const ctx = loadAppSandbox({
        fetch: async (url) => {
            if (String(url).includes('/api/tick')) {
                tickHits++;
                throw new Error('Failed to fetch');
            }
            return { ok: true, status: 200, json: async () => ({}) };
        },
    });
    t.after(ctx.cleanup);

    const api = ctx.sb.window.MT5API;
    await api._bootGistGatePromise?.catch?.(() => {});
    await api._activeSyncPromise?.catch?.(() => {});

    ctx.sb.window.TVMt5TunnelGuard.fastRecoverEndpoints = async () => {
        fastRecoverCalls++;
        return { recovered: 0 };
    };

    const ep = { id: 'ep1', name: 'oracle', url: 'https://your-dead-bridge.trycloudflare.com/gw_1', enabled: true, status: 'online', apiKey: 'k1234' };
    api.endpoints = [ep];
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, is_connected: true }];
    api.activeAccountId = 'acc1';
    api._bootGistGateSettled = true;
    api._secretsDecrypted = true;
    api._lastTickReceivedTime = 0;
    api.tickListeners.set(() => {}, { endpointId: 'ep1', accountId: 'acc1', symbol: 'XAUUSD' });

    const beforeLen = ctx.intervals.length;
    api.startFallbackTickPolling();
    const pollEntry = ctx.intervals[ctx.intervals.length - 1];
    assert.ok(ctx.intervals.length > beforeLen && pollEntry && typeof pollEntry.fn === 'function');

    await pollEntry.fn();
    // Immediate back-to-back tick must be throttled (< 3.5s)
    await pollEntry.fn();
    assert.equal(tickHits, 1);
    // After the 3.5s HTTP fallback window elapses, 2nd failure marks offline and triggers fast recovery
    api._lastHttpTickPollAt = 0;
    await pollEntry.fn();
    assert.equal(tickHits, 2);
    assert.equal(ep.status, 'offline');
    assert.equal(fastRecoverCalls, 1);

    // Next interval tick must not hit /api/tick while offline
    await pollEntry.fn();
    assert.equal(tickHits, 2);
});
