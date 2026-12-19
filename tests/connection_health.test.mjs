import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadHealth() {
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL('../public/features/connection_health.js', import.meta.url), 'utf8'), ctx, { filename: 'connection_health.js' });
    return ctx.TVConnectionHealth;
}

test('MT5 health flips from online green to degraded amber on stalled ticks, REST fallback, and order timeout', () => {
    const ch = loadHealth();
    const now = Date.now();
    const ep = { id: 'ep1', enabled: true, status: 'online', ping: 25 };
    const acc = { id: 'a1', login: 202905108, is_connected: true };
    const ws = { readyState: 1 };
    const api = {
        accounts: [acc],
        getActiveAccount: () => acc,
        getEndpointForAccount: () => ep,
        wsSockets: new Map([['ep1', ws]]),
        tickListeners: new Map([[() => {}, { symbol: 'BTCUSD' }]]),
        _lastTickReceivedTime: now - 1500
    };

    // 1. Healthy online + WS + live ticks
    let h = ch.evaluateMt5Health(api, acc, { nowMs: now });
    assert.equal(h.state, 'online');
    assert.equal(h.label, 'Live · WS');
    assert.equal(h.shortBadge, 'WS');

    // 2. Ticks stalled >= 10s -> amber degraded, NEVER solid green!
    api._lastTickReceivedTime = now - 14000;
    h = ch.evaluateMt5Health(api, acc, { nowMs: now });
    assert.equal(h.state, 'degraded');
    assert.equal(h.label, 'Ticks Stalled');
    assert.equal(h.shortBadge, 'STALL');

    // 3. Order timeout / ReadTimeout -> amber degraded immediately even when ticks resume!
    api._lastTickReceivedTime = now - 1000;
    ch.recordOrderError('mt5', 'a1', 'Close position failed: ReadTimeout', now);
    h = ch.evaluateMt5Health(api, acc, { nowMs: now + 500 });
    assert.equal(h.state, 'degraded');
    assert.equal(h.label, 'Order Timeout');
    assert.equal(h.shortBadge, 'ERR!');

    // Clears automatically on order success
    ch.recordOrderOk('mt5', 'a1');
    assert.equal(ch.evaluateMt5Health(api, acc, { nowMs: now + 600 }).state, 'online');

    // 4. Closed WS -> REST Only
    ws.readyState = 3;
    h = ch.evaluateMt5Health(api, acc, { nowMs: now + 700 });
    assert.equal(h.state, 'degraded');
    assert.equal(h.label, 'REST Only');
    assert.equal(h.shortBadge, 'REST');

    // 5. Bridge offline -> red offline
    ep.status = 'offline';
    h = ch.evaluateMt5Health(api, acc, { nowMs: now + 800 });
    assert.equal(h.state, 'offline');
    assert.equal(h.shortBadge, 'OFF');
});

test('FYERS health clearly distinguishes Live WS, REST Only, WebUI Only, and Offline', () => {
    const ch = loadHealth();
    assert.equal(ch.evaluateFyersHealth({}, { connected: true, hasApiToken: true, orderWsConnected: true }).state, 'online');
    const rest = ch.evaluateFyersHealth({}, { connected: true, hasApiToken: true, orderWsConnected: false });
    assert.equal(rest.state, 'degraded');
    assert.equal(rest.label, 'REST Only');
    const webui = ch.evaluateFyersHealth({}, { connected: false, hasApiToken: false, hasWebuiToken: true });
    assert.equal(webui.state, 'degraded');
    assert.equal(webui.label, 'WebUI Only');
    const off = ch.evaluateFyersHealth({}, { connected: false, hasApiToken: false, hasWebuiToken: false });
    assert.equal(off.state, 'offline');
    assert.equal(off.shortBadge, 'OFF');
});

test('installNoticeHook captures critical ReadTimeout close notifications automatically', () => {
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp,
        MT5API: { getActiveAccount: () => ({ id: 'acc9' }) },
        TVNotify: { show: () => true }
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL('../public/features/connection_health.js', import.meta.url), 'utf8'), ctx, { filename: 'connection_health.js' });
    ctx.TVNotify.show({ type: 'critical', message: 'Close position failed: ReadTimeout (worker request timed out waiting for MT5)' });
    const issue = ctx.TVConnectionHealth.getOrderIssue('mt5', 'acc9');
    assert.ok(issue && issue.message.includes('ReadTimeout'));
});
