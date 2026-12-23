import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = { window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Object, Promise, setTimeout, clearTimeout, setInterval, clearInterval, ...extra };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('streamToEvaluator aborts immediately when shouldCancel returns true', async () => {
    const S = loadMod('public/features/indicator_strategy/stream_loader.js').TVStrategyStreamLoader;
    let reads = 0, fed = 0, finished = 0;
    const bc = {
        readBars: async () => {
            reads++;
            return { bars: [{ time: 1700000000000 + reads * 60000, open: 100, high: 101, low: 99, close: 100 }] };
        },
    };
    const evaluator = {
        feedChunk: async () => { fed++; return 1; },
        finish: () => { finished++; return { ok: true, signals: [], barsCount: fed }; },
    };
    const out = await S.streamToEvaluator({
        bc, broker: 'MT5', readSym: 'XAUUSD', readRes: '1',
        startSec: 1700000000, endSec: 1700000000 + 5 * 365 * 86400, totalBarCount: 2000000,
        evaluator, willAggregate: false,
        shouldCancel: () => reads >= 1,
    });
    assert.equal(out.cancelled, true);
    assert.equal(reads, 1);
    assert.equal(fed, 0);
    assert.equal(finished, 0);
});

test('createStreamEvaluator.feedChunk exits early on shouldCancel', async () => {
    const H = loadMod('public/features/indicator_strategy/headless_pine.js').TVHeadlessPine;
    let calls = 0;
    const code = `({
        name: "CancelTest",
        metainfo: { inputs: [] },
        constructor: function() {
            this.init = function() {};
            this.main = function() {};
            this.signals = function() { return []; };
        }
    })`;
    const ev = H.createStreamEvaluator('CancelTest', { code, chunkSize: 2000 });
    assert.equal(ev.ok, true);
    const bars = Array.from({ length: 6000 }, (_, i) => ({ time: 1700000000000 + i * 60000, open: 1, high: 2, low: 1, close: 2 }));
    const r = await ev.feedChunk(bars, null, () => { calls++; return calls >= 2; });
    assert.equal(r, -1);
    assert.equal(calls, 2);
});

test('strategy_panel_ui.paintProgressEl avoids redundant textContent writes (no childList churn)', () => {
    let textWrites = 0;
    const makeNode = (cls) => {
        let _t = '';
        return {
            className: cls,
            style: { display: '', width: '' },
            disabled: false,
            _cls: new Set(),
            classList: { contains: (c) => false, toggle: () => {} },
            get textContent() { return _t; },
            set textContent(v) { textWrites++; _t = String(v); },
            setAttribute() {},
            appendChild() {},
            querySelector: (sel) => nodes[sel] || null,
        };
    };
    const nodes = {
        '.tvsp-prog-lbl': makeNode('tvsp-prog-lbl'),
        '.tvsp-prog-fill': makeNode('tvsp-prog-fill'),
        '.tvsp-prog-meta': makeNode('tvsp-prog-meta'),
        '#tvsp-prog-bar': makeNode('tvsp-prog'),
    };
    nodes['#tvsp-prog-bar'].classList = {
        contains: (c) => nodes['#tvsp-prog-bar']._cls.has(c),
        toggle: (c, on) => { if (on) nodes['#tvsp-prog-bar']._cls.add(c); else nodes['#tvsp-prog-bar']._cls.delete(c); },
    };
    const doc = {
        getElementById: (id) => (id === 'tv-dock-slot-paper' ? nodes['#slot'] : null),
        head: { appendChild() {} },
        createElement: () => makeNode(''),
    };
    nodes['#slot'] = { querySelector: (sel) => (sel === '#tvsp-prog-bar' ? nodes['#tvsp-prog-bar'] : null), appendChild() {} };
    const UI = loadMod('public/features/indicator_strategy/strategy_panel_ui.js', { document: doc, setInterval: () => 1, clearInterval: () => {} }).TVStrategyPanelUI;
    UI.syncProgress(25, '2/3 Streaming 2014…', { busy: true });
    const afterFirst = textWrites;
    assert.ok(afterFirst > 0);
    UI.ensureProgressMount(nodes['#slot']);
    UI.ensureProgressMount(nodes['#slot']);
    assert.equal(textWrites, afterFirst, 'Repeated ensureProgressMount must not rewrite unchanged textContent');
    UI.syncProgress(0, '');
});

test('paper_strategy_tabs disconnects MutationObserver during injectSubTabs (no empty-strategy loop)', () => {
    let obsCb = null, disconnects = 0, observes = 0, taken = 0;
    class FakeMO {
        constructor(cb) { obsCb = cb; }
        disconnect() { disconnects++; }
        observe() { observes++; }
        takeRecords() { taken++; return []; }
    }
    const tabsBar = { querySelectorAll: () => [], querySelector: () => null, appendChild() {} };
    const slot = {
        querySelector: (sel) => (sel === '.tv-bp-subtabs' ? tabsBar : null),
        querySelectorAll: () => [],
        addEventListener() {},
        classList: { remove() {}, add() {} },
    };
    let ensureCalls = 0;
    const sb = loadMod('public/features/indicator_strategy/paper_strategy_tabs.js', {
        MutationObserver: FakeMO,
        addEventListener: () => {},
        document: {
            getElementById: (id) => (id === 'tv-dock-slot-paper' ? slot : null),
            createElement: () => ({ id: '', textContent: '', style: {}, setAttribute() {}, addEventListener() {} }),
            head: { appendChild() {} },
            querySelector: () => null,
        },
        TVStrategyPanelUI: { ensureProgressMount: () => { ensureCalls++; if (obsCb) obsCb(); } },
        TVStrategySettings: { syncPersistentMismatchBar: () => {} },
    });
    sb.TVPaperStrategyTabs.init();
    ensureCalls = 0;
    obsCb();
    assert.equal(ensureCalls, 1, 'Re-entrant MutationObserver callback inside ensureProgressMount must be ignored');
    assert.ok(disconnects >= 1 && observes >= 2 && taken >= 1);
});
