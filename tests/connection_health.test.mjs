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
        tickListeners: new Map([[() => {}, { symbol: 'BTCUSD', accountId: 'a1' }]]),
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
    const idle = ch.evaluateFyersHealth({}, { connected: true, hasApiToken: true, orderWsConnected: false, orderWsStandby: true });
    assert.equal(idle.state, 'standby');
    assert.equal(idle.shortBadge, 'IDLE');
    assert.equal(idle.label, 'Standby');
    const viaLeader = ch.evaluateFyersHealth({}, { connected: true, hasApiToken: true, orderWsConnected: true, orderWsViaLeader: true });
    assert.equal(viaLeader.state, 'online');
    assert.equal(viaLeader.shortBadge, 'WS');
    assert.ok(viaLeader.tooltip.includes('BroadcastChannel'));
    const conn = ch.evaluateFyersHealth({}, { connected: true, hasApiToken: true, orderWsConnected: false, orderWsConnecting: true });
    assert.equal(conn.state, 'connecting');
    assert.equal(conn.label, 'Connecting…');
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

test('TVHealCoord coordinates tabs via BroadcastChannel, prioritizes open chart endpoint, and tints chart offline/degraded', () => {
    const bus = [];
    class FakeBC {
        constructor(name) { this.name = name; this.onmessage = null; bus.push(this); }
        postMessage(data) { for (const peer of bus) if (peer !== this && peer.name === this.name && peer.onmessage) peer.onmessage({ data }); }
    }
    const overlaySrc = fs.readFileSync(new URL('../public/features/connection_health/ui_overlay.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(overlaySrc), false, 'Must never call localStorage.setItem (Tag 14 protection)');

    const mkDom = () => {
        const els = new Map();
        const mkEl = (id) => ({ id, style: {}, dataset: {}, textContent: '', title: '', children: [], appendChild(c) { this.children.push(c); if (c.id) els.set(c.id, c); }, querySelector(sel) { return els.get(sel.replace(/^#/, '')) || null; } });
        els.set('tv_chart_container', mkEl('tv_chart_container'));
        return { hidden: false, body: mkEl('body'), getElementById: (id) => els.get(id) || null, querySelector: () => els.get('tv_chart_container'), createElement: () => mkEl(''), addEventListener: () => {} };
    };

    const mkTab = (healthState, epUrl = 'https://old.example.com') => {
        const doc = mkDom();
        const ep = { id: 'ep_chart', url: epUrl, status: 'offline' };
        const ctx = {
            console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp,
            BroadcastChannel: FakeBC,
            document: doc,
            setTimeout: () => 0,
            setInterval: () => 0,
            MT5API: {
                endpoints: [{ id: 'ep_other', url: 'https://other.example.com' }, ep],
                getActiveAccount: () => ({ id: 'a1' }),
                getEndpointForAccount: (id) => (id === 'a1' ? ep : null),
                _resetEndpointBackoff: () => {},
                ensureWebSocket: () => {}
            },
            TVConnectionHealth: { getActiveChartHealth: () => healthState.current }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        vm.createContext(ctx);
        vm.runInContext(overlaySrc, ctx, { filename: 'ui_overlay.js' });
        return { ctx, doc, ep };
    };

    const hs = { current: { state: 'online', label: 'Live · WS', broker: 'mt5', tooltip: 'ok' } };
    const tabA = mkTab(hs);
    const tabB = mkTab(hs);

    // 1. Cross-tab lock prevents Tab B from spamming heal while Tab A is healing
    tabA.ctx.TVHealCoord.broadcastHealStart('fleet_recover', 10000);
    assert.equal(tabB.ctx.TVHealCoord.isRemoteHealActive('fleet_recover'), true);
    tabA.ctx.TVHealCoord.broadcastHealDone('fleet_recover', { recovered: 1 });
    assert.equal(tabB.ctx.TVHealCoord.isRemoteHealActive('fleet_recover'), false);

    // 2. Rotated URL broadcast updates Tab B instantly with zero extra Gist fetch
    tabA.ctx.TVHealCoord.broadcastEndpointUpdated('ep_chart', 'https://new.example.com', 'online');
    assert.equal(tabB.ep.url, 'https://new.example.com');
    assert.equal(tabB.ep.status, 'online');

    // 3. Chart-first ordering puts active chart's endpoint at index 0
    const ordered = tabA.ctx.TVHealCoord.orderEndpointsChartFirst(tabA.ctx.MT5API.endpoints, tabA.ctx.MT5API);
    assert.equal(ordered[0].id, 'ep_chart');

    // 4. Visual overlay: online hidden -> degraded amber -> offline red + desaturated -> online clean again
    tabA.ctx.TVHealCoord.syncChartOverlay();
    assert.equal(tabA.doc.getElementById('tv-chart-health-overlay'), null);
    hs.current = { state: 'degraded', label: 'Ticks Stalled', broker: 'mt5', tooltip: 'stalled' };
    tabA.ctx.TVHealCoord.syncChartOverlay();
    assert.equal(tabA.doc.getElementById('tv-chart-health-overlay').style.display, 'block');
    assert.equal(tabA.doc.getElementById('tv_chart_container').style.filter, '');
    hs.current = { state: 'offline', label: 'Bridge Offline', broker: 'mt5', tooltip: 'off' };
    tabA.ctx.TVHealCoord.syncChartOverlay();
    assert.match(tabA.doc.getElementById('tv_chart_container').style.filter, /saturate/);
    hs.current = { state: 'online', label: 'Live · WS', broker: 'mt5', tooltip: 'ok' };
    tabA.ctx.TVHealCoord.syncChartOverlay();
    assert.equal(tabA.doc.getElementById('tv-chart-health-overlay').style.display, 'none');
    assert.equal(tabA.doc.getElementById('tv_chart_container').style.filter, '');
});

test('Open chart broker/account stays strictly isolated (FYERS unaffected by MT5, Replay clean, MQ/AU avatars independent)', () => {
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp,
        TVBrokerPanel: { activeBroker: 'mt5', getBrokerSnapshot: () => ({ connected: true, hasApiToken: true, orderWsConnected: true }) },
        tvWidget: { activeChart: () => ({ symbol: () => 'MCX:GOLDM26DEC121000PE' }) },
        MT5API: {
            accounts: [
                { id: 'acc_ok', login: 26845513, server: 'FivePercentOnline-Real', nickname: '5ers', is_connected: true },
                { id: 'acc_off', login: 202905108, server: 'Deriv-Demo', nickname: 'Deriv', is_connected: false }
            ],
            getActiveAccount: function () { return this.accounts[1]; },
            getEndpointForAccount: (id) => ({ id: 'ep1', enabled: true, status: id === 'acc_ok' ? 'online' : 'offline' }),
            getCleanBrokerExchange: (a) => (a.server.includes('Deriv') ? 'DERIV' : '5ERS'),
            wsSockets: new Map([['ep1', { readyState: 1 }]]),
            tickListeners: new Map([[() => {}, { symbol: 'BTCUSD', accountId: 'acc_off' }]]),
            _lastTickReceivedTime: Date.now() - 25000
        },
        FyersAPI: { token: 'ok' }
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL('../public/features/connection_health.js', import.meta.url), 'utf8'), ctx, { filename: 'connection_health.js' });

    // 1. FYERS MCX chart MUST evaluate FYERS (online), even though bottom dock tab is 'mt5' and MT5 is offline/stalled!
    const fyChart = ctx.TVConnectionHealth.getActiveChartHealth();
    assert.equal(fyChart.broker, 'fyers');
    assert.equal(fyChart.state, 'online');

    // 2. MT5 5ers chart stays GREEN/online even while Deriv is offline with stalled ticks!
    ctx.tvWidget = { activeChart: () => ({ symbol: () => '5ERS:XAUUSD' }) };
    const mt5Chart = ctx.TVConnectionHealth.getActiveChartHealth();
    assert.equal(mt5Chart.broker, 'mt5');
    assert.equal(mt5Chart.accountId, 'acc_ok');
    assert.equal(mt5Chart.state, 'online');

    // 3. Fleet summary for MQ avatar flags Deriv offline (1/2 Live · 1 Offline)
    const sum = ctx.TVConnectionHealth.getFleetSummary(ctx.MT5API);
    assert.equal(sum.online, 1);
    assert.equal(sum.offline, 1);
    assert.ok(sum.issues.some((s) => s.includes('Deriv')));
});
