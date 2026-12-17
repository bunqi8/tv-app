import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeElement(tag = 'div') {
    const attrs = {};
    const listeners = {};
    const cls = new Set();
    const el = {
        tagName: tag.toUpperCase(),
        id: '',
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        isConnected: true,
        style: {},
        children: [],
        classList: {
            add: (...c) => c.forEach(x => cls.add(x)),
            remove: (...c) => c.forEach(x => cls.delete(x)),
            toggle: (x, force) => {
                if (force === undefined) {
                    if (cls.has(x)) { cls.delete(x); return false; }
                    cls.add(x); return true;
                }
                if (force) cls.add(x); else cls.delete(x);
                return Boolean(force);
            },
            contains: (x) => cls.has(x)
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
        removeEventListener: (ev, fn) => {
            if (!listeners[ev]) return;
            listeners[ev] = listeners[ev].filter(f => f !== fn);
        },
        dispatchEvent: (ev) => {
            for (const fn of (listeners[ev?.type] || [])) fn(ev);
            return true;
        },
        appendChild: (c) => { el.children.push(c); return c; },
        remove: () => {},
        contains: (other) => other === el,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 100, top: 700, width: 34, height: 36, right: 134, bottom: 736 })
    };
    return el;
}

function loadReplayStack() {
    const store = new Map();
    const listeners = {};
    const docListeners = {};
    const bodyEl = makeElement('body');
    const headEl = makeElement('head');

    const ctx = {
        console,
        Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, Promise, RegExp, Error, parseInt, parseFloat, isNaN, isFinite,
        setTimeout, clearTimeout, setInterval, clearInterval,
        performance: { now: () => Date.now() },
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k)
        },
        sessionStorage: {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {}
        },
        document: {
            hidden: false,
            visibilityState: 'visible',
            activeElement: null,
            head: headEl,
            body: bodyEl,
            createElement: (tag) => makeElement(tag),
            getElementById: () => null,
            querySelector: () => null,
            addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
            removeEventListener: (ev, fn) => {
                if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter(f => f !== fn);
            }
        }
    };
    ctx.globalThis = ctx;
    ctx.window = ctx;
    ctx.addEventListener = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); };
    ctx.dispatchEvent = (ev) => {
        for (const fn of (listeners[ev?.type] || [])) fn(ev);
        return true;
    };

    const vmCtx = vm.createContext(ctx);
    const loadScript = (rel) => {
        const full = path.join(REPO_ROOT, 'public', rel.split('?')[0]);
        vm.runInContext(fs.readFileSync(full, 'utf8'), vmCtx, { filename: full });
    };

    ctx.TVLazyLoadFeature = async (rel) => {
        loadScript(rel);
        return rel;
    };

    loadScript('features/replay/math.js');
    loadScript('features/replay/trade_overlay.js');
    loadScript('features/replay/modals_ui.js');
    loadScript('features/replay/speed_menu_ui.js');
    loadScript('features/replay/menus_ui.js');
    loadScript('features/bar_replay.js');
    return { ctx, winRef: vm.runInContext('window', vmCtx), store, listeners, docListeners };
}

test('Modular Bar Replay stack wires cleanly and exposes all extracted methods', () => {
    const { ctx } = loadReplayStack();
    const rb = ctx.TVBarReplay;
    assert.ok(rb, 'window.TVBarReplay should be instantiated');
    assert.ok(ctx.TVReplayMath, 'window.TVReplayMath should be exported');
    assert.ok(ctx.TVReplaySpeedMenuUI, 'window.TVReplaySpeedMenuUI should be exported');

    const expectedMethods = [
        'getHoldSpeedDefaults',
        'setHoldSpeedDefaults',
        'resetHoldSpeedDefaults',
        '_getStepHoldPaceRate',
        '_getStepHoldIntervalMs',
        '_removeEntitySafe',
        '_resetTradeReplayShapes',
        'clearTradeReplayContext',
        '_syncTradeReplayVisuals',
        'getQueuedActionEta',
        'fastForwardToQueuedOrder',
        '_promptRewindChoice',
        '_promptExitWithFutureOrders',
        'openDateJumpModal',
        '_closeMenus',
        '_hideBarTooltip',
        '_showBarTooltip',
        '_bindBarTooltips',
        'getEligiblePaperAccounts',
        '_getSliderPaceConfig',
        '_openPopoverMenu',
        'openTimeTravelPopover'
    ];
    for (const m of expectedMethods) {
        assert.equal(typeof rb[m], 'function', `Expected BarReplayController method ${m}`);
    }
});

test('boot.js coordinates sequential math -> parallel sub-modules -> bar_replay.js', async () => {
    const loaded = [];
    const fakeWin = {
        TVLazyLoadFeature: async (p) => {
            loaded.push(p.split('?')[0]);
            return p;
        }
    };
    const full = path.join(REPO_ROOT, 'public/features/replay/boot.js');
    vm.runInContext(fs.readFileSync(full, 'utf8'), vm.createContext({ window: fakeWin, Promise }));
    await fakeWin.__tvBarReplayLoad;
    assert.deepEqual(loaded, [
        'features/replay/math.js',
        'features/replay/trade_overlay.js',
        'features/replay/modals_ui.js',
        'features/replay/speed_menu_ui.js',
        'features/replay/menus_ui.js',
        'features/bar_replay.js'
    ]);
});

test('Global hold defaults, speed menu HTML, and child blur guard work cleanly in Node VM', () => {
    const { ctx, winRef, store, listeners } = loadReplayStack();
    const rb = ctx.TVBarReplay;

    assert.deepEqual({ ...rb.getHoldSpeedDefaults() }, { backMaxBps: 10, fwdMaxBps: 25 });
    assert.equal(rb._getStepHoldPaceRate('back', 6000), 10);
    assert.equal(rb._getStepHoldPaceRate('fwd', 6000), 25);

    rb.setHoldSpeedDefaults({ backMaxBps: 26, fwdMaxBps: 60 }, true);
    assert.deepEqual(JSON.parse(store.get('tv_bar_replay_hold_defaults_v1')).backMaxBps, 26);
    assert.equal(rb._getStepHoldPaceRate('back', 6000), 26);
    assert.equal(rb._getStepHoldPaceRate('fwd', 6000), 60);

    const html = ctx.TVReplaySpeedMenuUI.buildSpeedPopoverHtml(rb, {
        isDark: true, bg: '#1e222d', hoverBg: '#2a2e39', activeBg: '#2962ff',
        border: '#2a2e39', fg: '#d1d4dc', muted: '#787b86', scrollThumb: '#555', rowCss: ''
    });
    assert.ok(html.includes('id="tv-rp-hold-back-inp"'));
    assert.ok(html.includes('value="26"'));
    assert.ok(html.includes('id="tv-rp-hold-fwd-inp"'));
    assert.ok(html.includes('value="60"'));

    rb.resetHoldSpeedDefaults();
    assert.deepEqual({ ...rb.getHoldSpeedDefaults() }, { backMaxBps: 10, fwdMaxBps: 25 });

    // Verify blur handler ignores unrelated target != window
    rb._stepHoldDir = 'fwd';
    rb._bindGlobalHoldRelease();
    for (const fn of (listeners.blur || [])) fn({ target: makeElement('input') });
    assert.equal(rb._stepHoldDir, 'fwd', 'Child element blur must not stop hold');
    for (const fn of (listeners.blur || [])) fn({ target: winRef });
    assert.equal(rb._stepHoldDir, '', 'Real window blur must stop hold');
});
