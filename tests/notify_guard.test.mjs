import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ng = require('../public/features/notify_guard.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('isConnectionSuccessToast matches MT5 connect, reconnect, and auto-heal banners only on success', () => {
    assert.equal(ng.isConnectionSuccessToast('success', 'Deriv-Demo connected (#41350805 · Deriv-Demo) — live candles ready'), true);
    assert.equal(ng.isConnectionSuccessToast('success', 'Auto-Healed Account — Deriv-DemoNoSwap broker verified & secured in Bridge DPAPI'), true);
    assert.equal(ng.isConnectionSuccessToast('success', 'MT5 Account Reconnected: Deriv-DemoNoSwap is back online.'), true);
    assert.equal(ng.isConnectionSuccessToast('error', 'MT5 Account Disconnected: offline'), false);
    assert.equal(ng.isConnectionSuccessToast('success', 'Position Closed · #1234: BUY 0.01 BTCUSD'), false);
});

test('evaluateToast coalesces simultaneous connect/auto-heal/reconnect banners into 1 unified toast', () => {
    ng.resetState();
    const t0 = 1000000;
    const r1 = ng.evaluateToast({ id: 'mt5-chart-conn', type: 'success', message: 'Deriv-Demo connected — live candles ready', durationMs: 2500 }, t0);
    assert.equal(r1.suppress, false);
    assert.equal(r1.opts.id, 'mt5-chart-conn');
    assert.equal(r1.opts.replaceMessage, true);

    // 1s later: backend Alert Hub & auto-heal both fire -> suppressed cleanly!
    const r2 = ng.evaluateToast({ groupKey: 'hub_mt5', type: 'success', message: 'MT5 Account Reconnected: Deriv-DemoNoSwap is back online.' }, t0 + 1000);
    assert.equal(r2.suppress, true);
    assert.equal(r2.reason, 'conn_cooldown');

    const r3 = ng.evaluateToast({ id: 'mt5-switch', type: 'success', message: 'Auto-Healed Account — Deriv-DemoNoSwap broker verified' }, t0 + 2000);
    assert.equal(r3.suppress, true);

    // After 21s cooldown: allowed again
    const r4 = ng.evaluateToast({ id: 'mt5-chart-conn', type: 'success', message: 'Deriv-Demo connected — live candles ready' }, t0 + 21000);
    assert.equal(r4.suppress, false);
});

test('evaluateToast suppresses identical duplicate spam within 12s but never drops errors or live progress', () => {
    ng.resetState();
    const t0 = 2000000;
    assert.equal(ng.evaluateToast({ type: 'info', message: 'Saved settings' }, t0).suppress, false);
    assert.equal(ng.evaluateToast({ type: 'info', message: 'Saved   settings' }, t0 + 3000).suppress, true);
    assert.equal(ng.evaluateToast({ type: 'info', message: 'Saved settings' }, t0 + 13000).suppress, false);

    // Critical/error and persistent progress updates (durationMs === 0) must NEVER be dropped
    assert.equal(ng.evaluateToast({ type: 'error', message: 'Market is closed (code 10018)' }, t0 + 100).suppress, false);
    assert.equal(ng.evaluateToast({ type: 'error', message: 'Market is closed (code 10018)' }, t0 + 200).suppress, false);
    assert.equal(ng.evaluateToast({ type: 'info', message: 'Downloading...', durationMs: 0 }, t0 + 100).suppress, false);
    assert.equal(ng.evaluateToast({ type: 'info', message: 'Downloading...', durationMs: 0 }, t0 + 200).suppress, false);
});

test('installNotifyGuard wraps TVNotify.show idempotently and source wiring is intact', () => {
    ng.resetState();
    const calls = [];
    const fakeNotify = { show: (o) => { calls.push(o); return 'ok'; }, dismiss: () => {} };
    assert.equal(ng.installNotifyGuard(fakeNotify), true);
    assert.equal(ng.installNotifyGuard(fakeNotify), false);
    fakeNotify.show({ type: 'success', message: 'Deriv-Demo connected — live candles ready' });
    fakeNotify.show({ type: 'success', message: 'MT5 Account Reconnected: Deriv-Demo is back online.' });
    assert.equal(calls.length, 1);

    const mt5Api = fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8');
    assert.ok(mt5Api.includes('if (isStagedOffline && window.MT5UI?.showFloatingSwitchToast)'), 'background DPAPI auto-heal must not spam toast');
    const hub = fs.readFileSync(path.join(ROOT, 'public/features/alerts_hub.js'), 'utf8');
    assert.ok(hub.includes('notify_guard.js'), 'alerts_hub must load notify_guard.js');
    assert.ok(hub.includes("id: isConnEv ? 'mt5-chart-conn' : undefined"), 'alerts_hub must unify reconnect events onto mt5-chart-conn');
});
