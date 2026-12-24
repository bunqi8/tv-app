import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FR_SRC = fs.readFileSync(path.join(REPO, 'public/flight_recorder.js'), 'utf8');

function makeStore(init = {}) {
    const map = new Map(Object.entries(init));
    const writes = [];
    return {
        writes,
        get length() { return map.size; },
        key: (i) => Array.from(map.keys())[i] ?? null,
        getItem: (k) => map.has(k) ? map.get(k) : null,
        setItem: (k, v) => { writes.push(k); map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
    };
}

function bootTab({ ls, ss }) {
    const intervalFns = [];
    const doc = {
        hidden: false, readyState: 'complete',
        head: { appendChild() {}, children: [] },
        body: { appendChild() {}, children: [] },
        documentElement: { classList: { contains: () => false }, getAttribute: () => null, appendChild() {} },
        createElement: () => ({ id: '', style: { cssText: '' }, setAttribute() {}, getAttribute: () => null, addEventListener() {}, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], classList: { contains: () => false, toggle() {} } }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    const win = {
        document: doc,
        localStorage: ls,
        sessionStorage: ss,
        navigator: { userAgent: 'TestUA' },
        location: { href: 'https://bunqi8.github.io/', origin: 'https://bunqi8.github.io' },
        performance: { now: () => 10, memory: { usedJSHeapSize: 120 * 1048576, totalJSHeapSize: 150 * 1048576, jsHeapSizeLimit: 4192 * 1048576 } },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        setInterval: (fn) => { intervalFns.push(fn); return intervalFns.length; },
        clearInterval: () => {},
        setTimeout: () => 1,
        clearTimeout: () => {},
        fetch: async () => ({ ok: true, json: async () => ({}) }),
        CSS: { escape: (s) => s },
        CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
        Storage: class { setItem() {} getItem() { return null; } },
        MutationObserver: class { observe() {} disconnect() {} },
        WebSocket: { OPEN: 1 },
    };
    win.window = win;
    vm.runInNewContext(FR_SRC, {
        ...win, console, Array, Set, Map, Number, String, Boolean, Math, Date, Object, Promise, Error, JSON, URL, RegExp,
    });
    return { fr: win.FlightRecorder, tick: () => intervalFns.forEach((fn) => fn()) };
}

test('new sibling tab ignores active session in localStorage and writes zero heartbeat IPC to localStorage', () => {
    const sharedLs = makeStore({
        tv_fr_session_current: JSON.stringify({ sessionId: 'tab_a', startTime: Date.now() - 600000, lastHeartbeatTime: Date.now() - 5000, orderlyShutdown: false, uptimeSec: 595 }),
        tv_fr_timeline_ring: JSON.stringify([{ t: Date.now() - 5000, mem: { usedMB: 230, pctOfLimit: 6 }, recentErrorsCount: 0 }]),
        tv_fr_last_crash_report: JSON.stringify({
            sessionId: 'legacy_fp',
            diagnosis: { verdict: 'SUMMARY' },
            finalSnapshot: { mem: { usedMB: 232, pctOfLimit: 6 }, recentErrorsCount: 0 },
        }),
    });
    const tabBss = makeStore();
    const { fr, tick } = bootTab({ ls: sharedLs, ss: tabBss });
    assert.equal(fr._pendingCrashAutopsy, null);
    assert.equal(sharedLs.getItem('tv_fr_session_current'), null);
    assert.equal(sharedLs.getItem('tv_fr_timeline_ring'), null);
    assert.equal(sharedLs.getItem('tv_fr_last_crash_report'), null);

    sharedLs.writes.length = 0;
    for (let i = 0; i < 6; i++) tick();
    assert.equal(sharedLs.writes.includes('tv_fr_session_current'), false);
    assert.equal(sharedLs.writes.includes('tv_fr_timeline_ring'), false);
    assert.equal(tabBss.writes.includes('tv_fr_session_current'), true);
});

test('same-tab crash preserved in sessionStorage IS detected on reload while autoHealReload is ignored', () => {
    const sharedLs = makeStore();
    const crashedSs = makeStore({
        tv_fr_session_current: JSON.stringify({ sessionId: 'real_crash', startTime: Date.now() - 120000, lastHeartbeatTime: Date.now() - 10000, orderlyShutdown: false, uptimeSec: 110 }),
        tv_fr_timeline_ring: JSON.stringify([{ t: Date.now() - 10000, mem: { usedMB: 3100, pctOfLimit: 74 }, recentErrorsCount: 2 }]),
    });
    const { fr } = bootTab({ ls: sharedLs, ss: crashedSs });
    assert.ok(fr._pendingCrashAutopsy);
    assert.equal(fr._pendingCrashAutopsy.sessionId, 'real_crash');

    const healedSs = makeStore({
        tv_fr_session_current: JSON.stringify({ sessionId: 'healed', startTime: Date.now() - 120000, lastHeartbeatTime: Date.now() - 5000, orderlyShutdown: true, autoHealReload: true, uptimeSec: 115, finalMem: { usedMB: 3250 } }),
        tv_fr_timeline_ring: JSON.stringify([{ t: Date.now() - 5000, mem: { usedMB: 3250, pctOfLimit: 78 }, recentErrorsCount: 0 }]),
    });
    const healed = bootTab({ ls: makeStore(), ss: healedSs });
    assert.equal(healed.fr._pendingCrashAutopsy, null);
});
