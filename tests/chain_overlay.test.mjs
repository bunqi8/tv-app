import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadModule(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = { window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Float64Array, Number, String, Boolean, JSON, Object, ...extra };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('TVChainOverlayMath builds ascending interval-packed swimlanes and handles overlapping long-lived chains', () => {
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const t0 = Date.UTC(2026, 11, 22, 10, 0);
    const sim = {
        closedChains: [
            // Newest-first (matches tester_math.js)
            { chainId: 'C_SHORT', direction: 'LONG', startTime: t0 + 300_000, endTime: t0 + 600_000, netPnL: -5, returnPct: -0.1, status: 'CLOSED', entries: [{ time: t0 + 300_000, price: 3590 }], exits: [{ time: t0 + 600_000, price: 3585, pnl: -5, tag: 'TL_SL' }] },
            { chainId: 'C_LONG', direction: 'LONG', startTime: t0, endTime: t0 + 1_200_000, netPnL: 12, returnPct: 0.3, status: 'CLOSED', sl: 3567.91, tp: 3645.58, entries: [{ time: t0, price: 3580 }], exits: [{ time: t0 + 1_200_000, price: 3592, pnl: 12, tag: 'TL_TP_1R' }] },
        ],
        openChains: [
            { chainId: 'C_OPEN', direction: 'LONG', startTime: t0 + 500_000, sl: 3588.8, tp: 3615, markPrice: 3602, unrealizedPnL: 8, unrealizedReturnPct: 0.2, status: 'OPEN', entries: [{ time: t0 + 500_000, price: 3594 }], exits: [] },
        ],
    };
    const idx = M.buildChainIndex(sim, { maxLanes: 5, nowMs: t0 + 2_000_000 });
    assert.equal(idx.count, 3);
    assert.equal(idx.items[0].id, 'C_LONG');
    assert.equal(idx.items[0].lane, 0);
    assert.equal(idx.items[1].id, 'C_SHORT');
    assert.equal(idx.items[1].lane, 1); // overlaps C_LONG
    assert.equal(idx.items[2].id, 'C_OPEN');
    assert.equal(idx.items[2].lane, 2); // overlaps both

    // Viewport strictly AFTER C_LONG started and C_SHORT ended must STILL return C_LONG & C_OPEN!
    const q = M.queryVisibleChains(idx, t0 + 900_000, t0 + 1_500_000);
    assert.deepEqual(Array.from(q.items, (x) => x.id), ['C_LONG', 'C_OPEN']);
    assert.equal(q.overflow, false);

    assert.equal(M.pickLod(1.5), 'far');
    assert.equal(M.pickLod(5), 'normal');
    assert.equal(M.pickLod(14), 'detail');
    assert.ok(M.formatChainChip(idx.items[0], '$').includes('+$12.00'));
    assert.ok(M.formatChainTooltip(idx.items[0], '$').includes('SL: 3567.91'));
});

test('TVChainOverlayMath queries 60,000 chains in O(log N + visible) under 15ms', () => {
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const base = Date.UTC(2011, 0, 1);
    const closedChains = new Array(60000);
    for (let i = 0; i < 60000; i++) {
        const s = base + i * 300_000;
        closedChains[i] = {
            chainId: `C${i}`, direction: 'LONG', startTime: s, endTime: s + 600_000,
            netPnL: i % 2 === 0 ? 4 : -2, status: 'CLOSED',
            entries: [{ time: s, price: 2000 }], exits: [{ time: s + 600_000, price: 2002, pnl: 4 }],
        };
    }
    const idx = M.buildChainIndex({ closedChains, openChains: [] }, { maxLanes: 5 });
    assert.equal(idx.count, 60000);
    assert.equal(idx.lanesUsed <= 5, true);
    const t0 = performance.now();
    const target = base + 42000 * 300_000;
    const q = M.queryVisibleChains(idx, target, target + 6000_000, 120);
    const elapsed = performance.now() - t0;
    assert.ok(q.items.length > 0 && q.items.length <= 25);
    assert.ok(elapsed < 15, `expected <15ms query, got ${elapsed.toFixed(2)}ms`);
});

test('TVChainProtocol hides tv_active_sl and tv_active_tp from pane circles (visible:false, display:8)', () => {
    const P = loadModule('public/features/indicator_strategy/chain_protocol.js').TVChainProtocol;
    const defStyles = P.buildStandardDefaultsStyles();
    assert.equal(defStyles.tv_active_sl.visible, false);
    assert.equal(defStyles.tv_active_sl.display, 8);
    assert.equal(defStyles.tv_active_tp.visible, false);
    assert.equal(defStyles.tv_active_tp.display, 8);
    // Shape markers stay visible
    assert.equal(defStyles.tv_entry_long.visible, true);
});

test('tester_math preserves sl/tp fields on simulated chains for hover guide lines', () => {
    const T = loadModule('public/features/indicator_strategy/tester_math.js').TVStrategyTesterMath;
    const t0 = Date.UTC(2026, 11, 22, 10, 0);
    const res = T.simulateSignals('S', [
        { time: t0, action: 'BUY', chainId: 'T1', price: 3600, sl: 3567.91, tp: 3645.58, tag: 'E1' },
    ], { symbol: 'DERIV:XAUUSD' });
    assert.equal(res.openChains.length, 1);
    assert.equal(res.openChains[0].sl, 3567.91);
    assert.equal(res.openChains[0].tp, 3645.58);
});

test('TVStudyDrawRenderer runs registered overlay on empty scene store (main pane only)', () => {
    const mathMod = loadModule('public/features/study_draw/anchor_math.js');
    const rMod = loadModule('public/features/study_draw/canvas_renderer.js', { TVStudyDrawMath: mathMod.TVStudyDrawMath });
    const R = rMod.TVStudyDrawRenderer;
    let calls = 0, lastHitGroup = '';
    R.registerOverlay('test_ov', {
        draw: (_ctx, _axes, _w, _h, scratch, _vf, pushHit) => {
            calls++;
            pushHit(scratch, 10, 10, 40, 40, 'Chain tip', 'ov:C1');
        },
        onHoverGroup: (g) => { lastHitGroup = g; },
    });
    const fakeAxes = {
        ts: { indexToCoordinate: (i) => i * 10, visibleBarsStrictRange: () => ({ firstBar: () => 0 }) },
        ps: { priceToCoordinate: (p) => 200 - p },
        firstVal: 100,
        items: [{ index: 0, value: [1700000000, 100, 102, 99, 101] }, { index: 1, value: [1700000300, 101, 103, 100, 102] }],
        mdl: { mainSeries: () => ({ symbolInfo: () => ({ name: 'XAUUSD' }), interval: () => '5' }), allStudies: () => [] },
    };
    const pw = {
        _tvSdScratch: { hitCount: 0, hits: [], placedCount: 0, placed: [], stepSec: 300 },
        state: () => ({ model: () => ({ mainSeries: () => ({ priceScale: () => fakeAxes.ps, firstValue: () => 100, bars: () => ({ items: () => fakeAxes.items }), symbolInfo: () => ({ name: 'XAUUSD' }), interval: () => '5' }), timeScale: () => fakeAxes.ts, allStudies: () => [] }) }),
    };
    const ctx = { canvas: { clientWidth: 600, clientHeight: 300 }, save() {}, restore() {}, scale() {}, getTransform: () => ({ a: 1 }) };
    R.paintPaneLayer(pw, ctx, { pixelRatio: 1 }, {}, { getSceneMap: () => null }, 'fg', 1); // sub-pane ignored
    assert.equal(calls, 0);
    R.paintPaneLayer(pw, ctx, { pixelRatio: 1 }, {}, { getSceneMap: () => null }, 'fg', 0); // main pane runs
    assert.equal(calls, 1);
    assert.equal(pw._tvSdScratch.hits[0].groupId, 'ov:C1');
    assert.equal(lastHitGroup, '');
});

test('TVChainOverlay defaults enabled, persists toggle, and dispatches tv_chain_overlay_toggled', () => {
    const store = new Map();
    const events = [];
    const O = loadModule('public/features/indicator_strategy/chain_overlay.js', {
        localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, String(v)) },
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        dispatchEvent: (ev) => events.push(ev),
    }).TVChainOverlay;
    assert.equal(O.isEnabled(), true);
    assert.equal(O.toggle(), false);
    assert.equal(store.get(O.LS_KEY), '0');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'tv_chain_overlay_toggled');
    assert.equal(events[0].detail.enabled, false);
    assert.equal(O.toggle(), true);
    assert.equal(store.get(O.LS_KEY), '1');
});

test('TVChainOverlayMath assigns unique keys, combines realized+live P&L, and honors outcomeTag', () => {
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const t0 = Date.UTC(2026, 11, 22, 10, 0);
    const idx = M.buildChainIndex({
        closedChains: [
            { chainId: 'DUP', chainNumber: 1, direction: 'LONG', startTime: t0, endTime: t0 + 600_000, netPnL: -5, outcomeTag: 'TL_SL', status: 'CLOSED', entries: [{ time: t0, price: 100 }], exits: [{ time: t0 + 300_000, price: 95, pnl: -5, tag: 'HA_RED_EXIT' }] },
            { chainId: 'DUP', chainNumber: 2, direction: 'LONG', startTime: t0 + 700_000, endTime: t0 + 1_000_000, netPnL: 8, outcomeTag: 'TL_TP_1R', status: 'CLOSED', entries: [{ time: t0 + 700_000, price: 100 }], exits: [{ time: t0 + 1_000_000, price: 108, pnl: 8, tag: 'TL_TP_1R' }] },
        ],
        openChains: [
            { chainId: 'OPEN_ML', chainNumber: 3, direction: 'LONG', startTime: t0 + 1_200_000, openQty: 0.01, netPnL: -15.17, unrealizedPnL: 14.93, returnPct: -0.4, unrealizedReturnPct: 0.35, status: 'OPEN', entries: [{ time: t0 + 1_200_000, price: 100 }, { time: t0 + 1_500_000, price: 96 }], exits: [{ time: t0 + 1_300_000, price: 95, pnl: -15.17, tag: 'HA_RED_EXIT' }] },
            { chainId: 'WAIT_ML', chainNumber: 4, direction: 'SHORT', startTime: t0 + 2_000_000, openQty: 0, waitingReentry: true, netPnL: -4, unrealizedPnL: 0, status: 'OPEN', entries: [{ time: t0 + 2_000_000, price: 100 }], exits: [{ time: t0 + 2_100_000, price: 104, pnl: -4, tag: 'HA_GREEN_EXIT' }] },
        ],
    }, { maxLanes: 5, nowMs: t0 + 2_500_000 });
    assert.notEqual(idx.items[0].key, idx.items[1].key);
    assert.equal(idx.items[0].outcome, 'SL', 'outcomeTag TL_SL must override last leg HA_RED_EXIT');
    const openMl = idx.items.find((x) => x.id === 'OPEN_ML');
    assert.equal(Number(openMl.pnl.toFixed(2)), -0.24);
    assert.ok(M.formatChainTooltip(openMl, '$').includes('Closed: −$15.17 · Live: +$14.93'));
    const waitMl = idx.items.find((x) => x.id === 'WAIT_ML');
    assert.equal(waitMl.outcome, 'WAIT');
    assert.ok(M.formatChainTooltip(waitMl, '$').includes('Live: Waiting'));

    // Crosshair lookup & structured inspector card model
    const atHits = M.findChainsAtTime(idx, t0 + 1_350_000);
    assert.deepEqual(Array.from(atHits, (x) => x.id), ['OPEN_ML']);
    assert.equal(M.findChainsAtTime(idx, t0 + 1_100_000).length, 0);
    assert.equal(M.formatDuration(45_000), '45s');
    assert.equal(M.formatDuration(4 * 3600_000 + 20 * 60_000), '4h 20m');
    assert.equal(M.formatDuration(2 * 86400_000 + 3 * 3600_000), '2d 3h');
    assert.ok(M.formatChainChip(openMl, '$', { withId: true }).includes('OPEN_ML'));
    const card = M.buildChainCardModel(openMl, '$');
    assert.equal(card.id, 'OPEN_ML');
    assert.equal(card.showSplit, true);
    assert.equal(card.realizedTxt, '−$15.17');
    assert.equal(card.liveTxt, '+$14.93');
    assert.equal(card.legCount, 2);
});

test('TVStudyDrawRenderer keeps group-only hitboxes (tip="") and routes iframe click/Esc callbacks', () => {
    const mathMod = loadModule('public/features/study_draw/anchor_math.js');
    const rMod = loadModule('public/features/study_draw/canvas_renderer.js', { TVStudyDrawMath: mathMod.TVStudyDrawMath });
    const R = rMod.TVStudyDrawRenderer;
    const events = [];
    R.registerOverlay('click_ov', {
        draw: (_ctx, _axes, _w, _h, scratch, _vf, pushHit) => {
            // Empty tip string MUST still be registered when groupId is set!
            pushHit(scratch, 20, 20, 60, 40, '', 'ov:C99');
        },
        onHoverGroup: (g) => events.push(`hover:${g}`),
        onClickGroup: (g) => events.push(`click:${g}`),
        onEscape: () => events.push('esc'),
    });
    const listeners = {};
    const docListeners = {};
    const fakeCv = {
        clientWidth: 600, clientHeight: 300, style: { cursor: '' },
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        addEventListener: (t, fn) => { listeners[t] = fn; },
        ownerDocument: { addEventListener: (t, fn) => { docListeners[t] = fn; } },
    };
    const fakeAxes = {
        ts: { indexToCoordinate: (i) => i * 10, visibleBarsStrictRange: () => ({ firstBar: () => 0 }) },
        ps: { priceToCoordinate: (p) => 200 - p },
        firstVal: 100,
        items: [{ index: 0, value: [1700000000, 100, 102, 99, 101] }, { index: 1, value: [1700000300, 101, 103, 100, 102] }],
        mdl: { mainSeries: () => ({ symbolInfo: () => ({ name: 'XAUUSD' }), interval: () => '5' }), allStudies: () => [] },
    };
    const pw = {
        canvas: () => fakeCv,
        _drawSources: () => {},
        _tvSdScratch: { hitCount: 0, hits: [], placedCount: 0, placed: [], stepSec: 300 },
        state: () => ({ model: () => ({ mainSeries: () => ({ priceScale: () => fakeAxes.ps, firstValue: () => 100, bars: () => ({ items: () => fakeAxes.items }), symbolInfo: () => ({ name: 'XAUUSD' }), interval: () => '5' }), timeScale: () => fakeAxes.ts, allStudies: () => [] }) }),
    };
    const ctx = { canvas: fakeCv, save() {}, restore() {}, scale() {}, getTransform: () => ({ a: 1 }) };
    R.attach({ _chartWidget: { paneWidgets: () => [pw] } });
    R.paintPaneLayer(pw, ctx, { pixelRatio: 1 }, {}, { getSceneMap: () => null }, 'fg', 0);
    assert.equal(pw._tvSdScratch.hitCount, 1);
    assert.equal(pw._tvSdScratch.hits[0].groupId, 'ov:C99');
    listeners.mousemove({ clientX: 30, clientY: 30 });
    assert.equal(fakeCv.style.cursor, 'pointer');
    listeners.pointerdown({ clientX: 30, clientY: 30 });
    listeners.pointerup({ clientX: 31, clientY: 30 });
    // Drag > 6px must NOT trigger click
    listeners.pointerdown({ clientX: 30, clientY: 30 });
    listeners.pointerup({ clientX: 50, clientY: 30 });
    // Click empty space clears pin
    listeners.pointerdown({ clientX: 200, clientY: 200 });
    listeners.pointerup({ clientX: 200, clientY: 200 });
    docListeners.keydown({ key: 'Escape' });
    assert.deepEqual(events, ['hover:ov:C99', 'click:ov:C99', 'click:', 'esc']);
});

test('tab_session restoreTabStrategy does NOT force-open a closed bottom dock', async () => {
    const opened = [];
    const subCalls = [];
    const ls = new Map([
        ['tv_bottom_dock_state_v2', JSON.stringify({ isOpen: false })],
    ]);
    const ss = new Map([
        ['tv_active_tab_strategy_v1', JSON.stringify({ strategyName: 'S1', accountId: 'paper_temp_s1', symbol: 'XAUUSD', res: '5', runMode: 'backtest', activeSub: 'chains', dockOpen: true })],
    ]);
    const TS = loadModule('public/features/indicator_strategy/tab_session.js', {
        localStorage: { getItem: (k) => ls.get(k) || null, setItem: (k, v) => ls.set(k, v) },
        sessionStorage: { getItem: (k) => ss.get(k) || null, setItem: (k, v) => ss.set(k, v), removeItem: (k) => ss.delete(k) },
        TVBottomDock: { isOpen: false, openTab: (t) => opened.push(t) },
        TVPaperStrategyTabs: { openSubTab: (sub, opts) => subCalls.push({ sub, silent: Boolean(opts?.silent) }) },
        TVStrategyTesterBridge: {
            setSignalSource: () => {},
            setRunMode: async () => {},
            openStandaloneTest: (_n, _s, _r, o) => subCalls.push({ standaloneSilent: Boolean(o?.silentDock) }),
        },
        TVTempPaper: { ensureTempAccount: () => ({ id: 'paper_temp_s1' }) },
    }).TVStratTabSession;
    await TS.restoreTabStrategy();
    assert.equal(opened.length, 0, 'Must never call openTab when dock was closed');
    assert.deepEqual(subCalls, [{ sub: 'chains', silent: true }, { standaloneSilent: true }]);
});
