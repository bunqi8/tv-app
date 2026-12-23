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

test('TVChainSpotlightDraw separates overlapping pills and clears HUD/bottom strip', () => {
    const S = loadModule('public/features/indicator_strategy/chain_spotlight_draw.js').TVChainSpotlightDraw;
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const res = S.resolvePillYs([
        { y: 120, ry: 120, text: 'TP' },
        { y: 120, ry: 120, text: 'SELL' },
        { y: 122, ry: 122, text: 'BE' },
        { y: 123, ry: 123, text: 'SL' },
    ], 54, 300, 16);
    for (let i = 1; i < res.length; i++) {
        assert.ok(res[i].ry - res[i - 1].ry >= 16, `expected >= 16px gap, got ${res[i].ry - res[i - 1].ry}`);
    }
    assert.ok(res[0].ry >= 54 && res[res.length - 1].ry <= 300);

    // Clamp from bottom bound when crowded near bottom
    const bot = S.resolvePillYs([
        { y: 298, ry: 298, text: 'A' },
        { y: 299, ry: 299, text: 'B' },
        { y: 300, ry: 300, text: 'C' },
    ], 54, 300, 16);
    assert.equal(bot[2].ry, 300);
    assert.equal(bot[1].ry, 284);
    assert.equal(bot[0].ry, 268);

    // drawSpotlight emits SELL, SL, TP→BE, ORIG TP, BE HIT, keeps top pill at y >= 31, and balances save/restore
    const texts = [];
    let saves = 0, restores = 0;
    const ctx = {
        save() { saves++; }, restore() { restores++; },
        beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {},
        fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
        measureText: (t) => ({ width: String(t).length * 6 }),
        fillText: (t, x, y) => texts.push({ t: String(t), x, y }),
        globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    };
    const ch = {
        dir: 'SHORT', outcome: 'BE', isOpen: false,
        startMs: Date.UTC(2026, 11, 23, 0, 30), endMs: Date.UTC(2026, 11, 23, 1, 5),
        sl: 3616.45, tp: 3605.16, origTp: 3592.00, beTrigger: 3610.00, beMoved: true, pnl: 0,
        legs: [{ n: 1, etMs: Date.UTC(2026, 11, 23, 0, 30), ep: 3605.16, xtMs: Date.UTC(2026, 11, 23, 1, 5), xp: 3605.16, pnl: 0, open: false }],
    };
    const sdMath = { clampCoord: (v) => v };
    const ps = { priceToCoordinate: (p) => 200 - (p - 3605) * 8 };
    S.drawSpotlight(ctx, {
        ch, M, sdMath, ps, fv: 3605, ts: {}, items: [], stepSec: 300, lastIdx: 10,
        resolveXMs: (_ts, _it, _m, _s, _l, ms) => ms === ch.startMs ? 100 : 140,
        sx: 100, ex: 140, startClipped: false, endClipped: false, plotW: 360, railTop: 420,
        isDark: false, curSym: '$', fontBase: 'sans-serif',
    });
    assert.equal(saves, restores, 'ctx.save() and ctx.restore() must stay balanced');
    const joined = texts.map((x) => x.t).join(' | ');
    for (const tok of ['SELL ·', 'BE HIT', 'SL 3616.45', 'SELL 3605.16', 'TP→BE 3605.16', 'ORIG TP 3592.00', 'BE ARMED 3610.00']) {
        assert.ok(joined.includes(tok), `missing expected spotlight label "${tok}" in: ${joined}`);
    }
    const headerPill = texts.find((x) => x.t.startsWith('SELL ·'));
    assert.ok(headerPill && headerPill.y >= 31, `header pill must clear top-right HUD, got y=${headerPill?.y}`);
});

test('computeChainPriceRange handles zoomed-in clipping, zoomed-out pancake, already-framed, and mobile heights', () => {
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    // 1. Clipped (too zoomed IN) -> zooms OUT to cover SL & TP with rail/HUD clearance
    const rOut = M.computeChainPriceRange({ from: 3585, to: 3630 }, [3561.43, 3657.71], { paneH: 520, railH: 66 });
    assert.equal(rOut.changed, true);
    assert.equal(rOut.reason, 'zoom_out');
    assert.ok(rOut.from < 3561.43 && rOut.to > 3657.71);

    // 2. Pancake (way too zoomed OUT like 3200..4000) -> zooms IN so trade fills safe viewport cleanly
    const rIn = M.computeChainPriceRange({ from: 3200, to: 4000 }, [3561.43, 3657.71], { paneH: 520, railH: 66 });
    assert.equal(rIn.changed, true);
    assert.equal(rIn.reason, 'zoom_in');
    assert.ok(rIn.from > 3450 && rIn.from < 3561.43 && rIn.to > 3657.71 && rIn.to < 3760, `unexpected zoom_in range ${JSON.stringify(rIn)}`);

    // 3. Already comfortably framed -> untouched
    const rOk = M.computeChainPriceRange({ from: 3540, to: 3680 }, [3580, 3645], { paneH: 520, railH: 66 });
    assert.equal(rOk.changed, false);
    assert.equal(rOk.reason, 'already_framed');

    // 4. Short mobile pane (paneH=260) reserves larger bottom fraction for rails + strip
    const rMob = M.computeChainPriceRange({ from: 3550, to: 3670 }, [3561.43, 3657.71], { paneH: 260, railH: 54 });
    assert.equal(rMob.changed, true);
    assert.ok((3561.43 - rMob.from) / (rMob.to - rMob.from) >= 0.30, 'mobile SL must clear bottom rails + strip');

    // 5. Status info covers RUNNING, WAITING, TP HIT, SL HIT, BE HIT, and TL_BE_TP outcomeTag
    const idx = M.buildChainIndex({
        closedChains: [
            { chainId: 'BE1', chainNumber: 1, direction: 'LONG', startTime: 1000, endTime: 2000, netPnL: 0, outcomeTag: 'TL_BE_TP', status: 'CLOSED', beMoved: true },
            { chainId: 'TP1', chainNumber: 2, direction: 'LONG', startTime: 3000, endTime: 4000, netPnL: 7.02, outcomeTag: 'TL_TP', status: 'CLOSED' },
            { chainId: 'SL1', chainNumber: 3, direction: 'SHORT', startTime: 5000, endTime: 6000, netPnL: -10.5, outcomeTag: 'TL_SL', status: 'CLOSED' },
        ],
        openChains: [
            { chainId: 'OP1', chainNumber: 4, direction: 'SHORT', startTime: 7000, openQty: 0.01, unrealizedPnL: -1.23, status: 'OPEN' },
            { chainId: 'WT1', chainNumber: 5, direction: 'LONG', startTime: 8000, openQty: 0, waitingReentry: true, exits: [{ time: 8100, price: 100, pnl: -2 }], netPnL: -2, status: 'OPEN' },
        ],
    }, { nowMs: 9000 });
    assert.equal(M.getChainStatusInfo(idx.items.find((x) => x.id === 'BE1'), '$').short, 'BE HIT');
    assert.equal(M.getChainStatusInfo(idx.items.find((x) => x.id === 'TP1'), '$').label, 'TP HIT · +$7.02');
    assert.equal(M.getChainStatusInfo(idx.items.find((x) => x.id === 'SL1'), '$').label, 'SL HIT · −$10.50');
    assert.equal(M.getChainStatusInfo(idx.items.find((x) => x.id === 'OP1'), '$').label, 'RUNNING · −$1.23');
    assert.equal(M.getChainStatusInfo(idx.items.find((x) => x.id === 'WT1'), '$').short, 'WAITING');
});

test('TVChainOverlay prevents flicker on candle-marker hover while auto-fitting on rail hover & pin', () => {
    const t0 = Date.UTC(2026, 11, 22, 10, 0);
    const wideRes = {
        config: { symbol: 'DERIV:XAUUSD' },
        closedChains: [
            { chainId: 'WIDE', chainNumber: 1, direction: 'LONG', startTime: t0, endTime: t0 + 300_000, sl: 3500, tp: 3700, netPnL: 10, status: 'CLOSED', entries: [{ time: t0, price: 3600 }], exits: [{ time: t0 + 300_000, price: 3610, pnl: 10 }] },
            { chainId: 'SMALL', chainNumber: 2, direction: 'LONG', startTime: t0 + 600_000, endTime: t0 + 900_000, sl: 3597, tp: 3610, netPnL: 5, status: 'CLOSED', entries: [{ time: t0 + 600_000, price: 3600 }], exits: [{ time: t0 + 900_000, price: 3605, pnl: 5 }] },
        ],
        openChains: [],
    };
    let handlers = null;
    const psCalls = [];
    let curRange = { from: 3590, to: 3620 };
    let autoScale = true;
    const psApi = {
        getVisiblePriceRange: () => ({ ...curRange }),
        setVisiblePriceRange: (r) => { curRange = { ...r }; psCalls.push({ kind: 'range', ...r }); },
        isAutoScale: () => autoScale,
        setAutoScale: (v) => { autoScale = Boolean(v); psCalls.push({ kind: 'auto', v: autoScale }); },
    };
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const sdMath = {
        itemIndex: (it, fb) => (it?.index ?? fb),
        itemTimeSec: (it) => Number(it?.value?.[0] || 0),
        binarySearchBarIndex: () => 1,
        clampCoord: (v) => v,
    };
    const fakeCtx = {
        save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
        quadraticCurveTo() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {},
        fillText() {}, measureText: () => ({ width: 20 }), setLineDash() {},
    };
    let fakeNow = 0;
    const sb = loadModule('public/features/indicator_strategy/chain_overlay.js', {
        localStorage: { getItem: () => null, setItem: () => {} },
        performance: { now: () => fakeNow },
        requestAnimationFrame: (fn) => { fakeNow += 200; fn(); return 0; },
        cancelAnimationFrame: () => {},
        TVChainOverlayMath: M,
        TVStudyDrawMath: sdMath,
        TVChartBridge: { getMainPriceScaleApi: () => ({ psApi }) },
        TVStrategyTesterBridge: { getActiveStrategyName: () => 'S1', getBuffer: () => ({ targetSym: 'XAUUSD', targetRes: '5' }), resolveDisplayCurrency: () => 'USD' },
        StrategyEngine: { activeStrategyName: 'S1', resultsByStrategy: new Map([['S1', wideRes]]) },
        TVStudyDrawRenderer: {
            registerOverlay: (_k, h) => { handlers = h; },
            ensureAttached: () => {},
            requestRepaint: () => {},
        },
        tvWidget: { activeChart: () => ({ symbol: () => 'XAUUSD', resolution: () => '5' }) },
    });
    sb.TVChainOverlay.init();
    assert.ok(handlers, 'overlay handlers must be registered');
    // Prime _cachedIndex via one draw pass
    const axes = {
        ts: { indexToCoordinate: (i) => i * 20, visibleBarsStrictRange: () => ({ firstBar: () => 0, lastBar: () => 10 }) },
        ps: { priceToCoordinate: (p) => 200 - (p - 3600) },
        firstVal: 3600,
        items: [
            { index: 0, value: [Math.floor(t0 / 1000), 3600, 3605, 3595, 3600] },
            { index: 1, value: [Math.floor((t0 + 900_000) / 1000), 3600, 3608, 3596, 3602] },
        ],
    };
    handlers.draw(fakeCtx, axes, 600, 400, { stepSec: 300 }, 0, () => {}, false, 'XAUUSD', '5');

    // 1. Hovering candle marker (ov:m:) MUST NOT shift price scale!
    handlers.onHoverGroup('ov:m:WIDE#1');
    assert.equal(psCalls.length, 0, 'marker hover must not change price scale');

    // 2. Hovering bottom rail (ov:r:) MUST fit price scale to include SL 3500 & TP 3700
    handlers.onHoverGroup('ov:r:WIDE#1');
    assert.ok(psCalls.some((c) => c.kind === 'auto' && c.v === false), 'rail hover disables autoScale');
    assert.ok(curRange.from < 3500 && curRange.to > 3700, `expected expanded range, got ${JSON.stringify(curRange)}`);

    // 3. Switching directly from WIDE rail to SMALL rail (fits inside base) restores base range & autoScale
    handlers.onHoverGroup('ov:r:SMALL#2');
    assert.equal(autoScale, true, 'switching to smaller chain must restore autoScale');
    assert.equal(Math.round(curRange.from), 3590);
    assert.equal(Math.round(curRange.to), 3620);

    // 4. Clicking candle marker pins WIDE -> expands price scale; Escape unpins -> restores!
    handlers.onHoverGroup('ov:m:WIDE#1');
    handlers.onClickGroup('ov:m:WIDE#1');
    assert.ok(curRange.from < 3500 && curRange.to > 3700, 'pinning marker must expand price scale');
    handlers.onEscape();
    assert.equal(autoScale, true, 'Escape must restore autoScale');
    assert.equal(Math.round(curRange.from), 3590);
    assert.equal(Math.round(curRange.to), 3620);

    // 5. Pressing Escape WHILE cursor is still parked on a bottom rail MUST still restore!
    handlers.onHoverGroup('ov:r:WIDE#1');
    handlers.onClickGroup('ov:r:WIDE#1');
    assert.ok(curRange.from < 3500 && curRange.to > 3700, 'rail pin must expand');
    handlers.onEscape();
    assert.equal(autoScale, true, 'Escape while hovered on rail must still restore autoScale');
    assert.equal(Math.round(curRange.from), 3590);
    assert.equal(Math.round(curRange.to), 3620);
});

test('TVChainOverlay hides rails, pill, inspector card, and restores price scale when buf.plotHidden is true', () => {
    const t0 = Date.UTC(2026, 11, 22, 10, 0, 0);
    const buf = { targetSym: 'XAUUSD', targetRes: '5', plotHidden: false };
    const sim = {
        strategyName: 'TL',
        openChains: [],
        closedChains: [{ chainId: 'C1', chainNumber: 1, direction: 'LONG', status: 'CLOSED', startTime: t0, endTime: t0 + 600_000, netPnL: 10, returnPct: 1, entries: [{ time: t0, price: 3600, qty: 1 }], exits: [{ time: t0 + 600_000, price: 3610, qty: 1 }], sl: 3500, tp: 3700 }],
    };
    const listeners = {};
    let handlers = null;
    let fillRects = 0;
    let hideAllCalls = 0;
    const pillEl = { id: 'tv-chain-ov-pill', style: { display: '' }, innerHTML: '', title: '', parentNode: null };
    const fakeCtx = new Proxy({}, {
        get: (_t, prop) => {
            if (prop === 'fillRect') return () => { fillRects++; };
            if (prop === 'measureText') return (s) => ({ width: String(s).length * 6 });
            return () => {};
        },
        set: () => true,
    });
    const ovMath = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const sdMath = { itemIndex: (it, fb) => (it?.index ?? fb), itemTimeSec: (it) => Number(it?.value?.[0] || 0), binarySearchBarIndex: () => 1, clampCoord: (v) => v };
    let curRange = { from: 3590, to: 3620 };
    let autoScale = true;
    const psApi = {
        isLocked: () => false,
        isAutoScale: () => autoScale,
        setAutoScale: (v) => { autoScale = v; },
        getVisiblePriceRange: () => ({ ...curRange }),
        setVisiblePriceRange: (r) => { curRange = { ...r }; },
    };
    let fakeNow = 0;
    const sb = loadModule('public/features/indicator_strategy/chain_overlay.js', {
        performance: { now: () => fakeNow },
        requestAnimationFrame: (fn) => { fakeNow += 250; fn(); return 0; },
        cancelAnimationFrame: () => {},
        addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
        document: { getElementById: (id) => (id === 'tv-chain-ov-pill' ? pillEl : null), addEventListener: () => {} },
        localStorage: { getItem: () => '1', setItem: () => {} },
        TVChainOverlayMath: ovMath,
        TVStudyDrawMath: sdMath,
        TVChainInspectorCard: { ensureHud: () => ({ id: 'tv-chain-hud', appendChild: () => {} }), hideAll: () => { hideAllCalls++; }, renderCard: () => {}, renderXhairChip: () => {}, bindHandlers: () => {} },
        TVChartBridge: { getMainPriceScaleApi: () => ({ psApi }) },
        TVStudyDrawRenderer: { registerOverlay: (_k, h) => { handlers = h; }, ensureAttached: () => {}, requestRepaint: () => {} },
        TVStrategyTesterBridge: { getActiveStrategyName: () => 'TL', getBuffer: () => buf, resolveDisplayCurrency: () => 'USD' },
        StrategyEngine: { activeStrategyName: 'TL', resultsByStrategy: new Map([['TL', sim]]) },
        tvWidget: { activeChart: () => ({ symbol: () => 'XAUUSD', resolution: () => '5' }) },
    });
    sb.TVChainOverlay.init();
    const axes = {
        ts: { indexToCoordinate: (i) => i * 20, visibleBarsStrictRange: () => ({ firstBar: () => 0, lastBar: () => 10 }) },
        ps: { priceToCoordinate: (p) => 200 - (p - 3600) },
        firstVal: 3600,
        items: [{ index: 0, value: [Math.floor(t0 / 1000), 3600, 3605, 3595, 3600] }, { index: 1, value: [Math.floor((t0 + 600_000) / 1000), 3600, 3610, 3598, 3610] }],
    };

    // Visible when not hidden
    handlers.draw(fakeCtx, axes, 600, 400, { stepSec: 300 }, 0, () => {}, false, 'XAUUSD', '5');
    assert.ok(fillRects > 0, 'expected swimlane rails drawn while visible');
    assert.equal(pillEl.style.display, 'inline-flex');
    handlers.onHoverGroup('ov:r:C1#1');
    handlers.onClickGroup('ov:r:C1#1');
    assert.equal(autoScale, false);

    // Hide Chart -> plotHidden=true + plot_toggle(plotEnabled:false) clears EVERYTHING
    fillRects = 0;
    hideAllCalls = 0;
    buf.plotHidden = true;
    for (const fn of (listeners.tv_strategy_chart_ctx_changed || [])) fn({ detail: { reason: 'plot_toggle', plotEnabled: false } });
    handlers.draw(fakeCtx, axes, 600, 400, { stepSec: 300 }, 0, () => {}, false, 'XAUUSD', '5');
    assert.equal(fillRects, 0, 'no rails/boxes may draw when Hide Chart is active');
    assert.equal(pillEl.style.display, 'none', '● Chains pill must hide');
    assert.ok(hideAllCalls >= 1, 'inspector card & crosshair chip must hide');
    assert.equal(autoScale, true, 'price scale must restore on Hide Chart');

    // Plot Chart back ON -> everything reappears cleanly
    buf.plotHidden = false;
    for (const fn of (listeners.tv_strategy_chart_ctx_changed || [])) fn({ detail: { reason: 'plot_toggle', plotEnabled: true } });
    handlers.draw(fakeCtx, axes, 600, 400, { stepSec: 300 }, 0, () => {}, false, 'XAUUSD', '5');
    assert.ok(fillRects > 0, 'rails must redraw after Plot Chart');
    assert.equal(pillEl.style.display, 'inline-flex', '● Chains pill must return after Plot Chart');
});

test('computeRiskReward and buildChainCardModel compute exact SL/TP distance, %, and R:R (including BE rescue)', () => {
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const buy = { dir: 'LONG', sl: 3514.19, tp: 3639.78, origTp: 0, beMoved: false, legs: [{ ep: 3588.64 }] };
    const r1 = M.computeRiskReward(buy);
    assert.equal(r1.slDistTxt, '−74.45');
    assert.equal(r1.tpDistTxt, '+51.14');
    assert.equal(r1.slPctTxt, '2.07%');
    assert.equal(r1.tpPctTxt, '1.43%');
    assert.equal(r1.rrTxt, '1:0.69');

    const be = { id: 'BE1', dir: 'LONG', lane: 0, startMs: 1000, endMs: 2000, sl: 3639.81, tp: 3717.45, origTp: 3761.31, beMoved: true, beTrigger: 3683.67, pnl: 0, retPct: 0, outcome: 'BE', isOpen: false, legs: [{ n: 1, ep: 3717.45, xp: 3717.45, etMs: 1000, xtMs: 2000, pnl: 0, open: false, tag: 'BE' }] };
    const m = M.buildChainCardModel(be, '$');
    assert.equal(m.slDistTxt, '−77.64');
    assert.equal(m.rrTxt, 'BE');
    assert.equal(m.origRrTxt, '1:0.56');
    assert.equal(m.origTpDistTxt, '+43.86');

    const tip = M.formatChainTooltip(be, '$');
    assert.ok(tip.includes('R:R BE (was 1:0.56)'));
});

test('TVChainInspectorCard renders SL/TP distances, R:R badge, and compact numeric count badge on eye pill', () => {
    const nodes = new Map();
    const mk = (id) => ({ id, style: {}, className: '', classList: { toggle() {} }, innerHTML: '', textContent: '', title: '', listeners: {}, addEventListener(e, fn) { this.listeners[e] = fn; }, appendChild(c) { nodes.set(c.id, c); }, insertBefore(c) { nodes.set(c.id, c); } });
    const host = mk('tv_chart_container');
    const sb = loadModule('public/features/indicator_strategy/chain_inspector_card.js', {
        document: {
            getElementById: (id) => (id === 'tv_chart_container' ? host : (nodes.get(id) || null)),
            createElement: () => mk(''),
            head: { appendChild() {} },
        },
        getComputedStyle: () => ({ position: 'relative' }),
    });
    const C = sb.TVChainInspectorCard;
    C.renderCard({
        key: 'T1', id: 'TLT_tqg6s0', dir: 'LONG', outcome: 'OPEN', statusShort: 'RUNNING',
        color: '#2563eb', pnlNum: 18.02, pnlTxt: '+$18.02', retTxt: '+0.50%',
        slTxt: '3514.19', slDistTxt: '−74.45', slPctTxt: '2.07%',
        tpTxt: '3639.78', tpDistTxt: '+51.14', tpPctTxt: '1.43%',
        rrTxt: '1:0.69', origRrTxt: '', beMoved: false, beTrigTxt: '3567.91',
        legCount: 1, durTxt: '9h', startTxt: '22 Dec 17:25', endTxt: 'LIVE', legs: [], moreLegs: 0,
    }, { pinned: true, isDark: false, railH: 48, paneBottom: 68, paneLeft: 56 });
    const cardHtml = nodes.get(C.CARD_ID).innerHTML;
    assert.ok(cardHtml.includes('−74.45 · 2.07%'));
    assert.ok(cardHtml.includes('+51.14 · 1.43%'));
    assert.ok(cardHtml.includes('R:R 1:0.69'));

    C.renderXhairChip(2, '00:10', false);
    const chip = nodes.get(C.XHAIR_ID);
    assert.equal(chip.textContent, '2');
    assert.ok(chip.title.includes('2 chains @ 00:10'));
    assert.equal(chip.style.display, 'inline-flex');

    C.positionHud({ visible: true, isDark: true, right: 94, bottom: 71 });
    const hud = nodes.get(C.HUD_ID);
    assert.equal(hud.style.right, '94px');
    assert.equal(hud.style.bottom, '71px');
});

test('TVChainOverlay draws tight real execution markers (zero ghost 56px zones), clusters overlaps, and hides native plotshapes', () => {
    const t0 = Date.UTC(2026, 11, 22, 10, 0), t1 = t0 + 300_000;
    const mathMod = loadModule('public/features/study_draw/anchor_math.js').TVStudyDrawMath;
    const ovMath = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const spDraw = loadModule('public/features/indicator_strategy/chain_spotlight_draw.js').TVChainSpotlightDraw;
    const sim = {
        closedChains: [
            { chainId: 'C_A', direction: 'SHORT', startTime: t0, endTime: t1, netPnL: 10, status: 'CLOSED', entries: [{ time: t0, price: 3590 }], exits: [{ time: t1, price: 3580, pnl: 10, tag: 'TL_TP' }] },
            { chainId: 'C_B', direction: 'SHORT', startTime: t0, endTime: t1 + 300_000, netPnL: -5, status: 'CLOSED', entries: [{ time: t0, price: 3591 }], exits: [{ time: t1 + 300_000, price: 3596, pnl: -5, tag: 'TL_SL' }] },
        ],
        openChains: [],
    };
    let capturedOv = null;
    const arcs = [], texts = [];
    const ctx = {
        canvas: { clientWidth: 600, clientHeight: 400 }, save() {}, restore() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
        quadraticCurveTo() {}, arc(x, y, r) { arcs.push({ x, y, r }); }, fill() {}, stroke() {}, fillText(t) { texts.push(String(t)); }, setLineDash() {}, measureText: () => ({ width: 20 }),
        globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    };
    const fakeItems = [0, 1, 2].map((i) => ({ index: i, value: [Math.floor((t0 + i * 300_000) / 1000), 3600, 3650, 3570, 3590] }));
    const axes = { items: fakeItems, ts: { indexToCoordinate: (i) => 100 + i * 40, visibleBarsStrictRange: () => ({ firstBar: () => 0, lastBar: () => 2 }) }, ps: { priceToCoordinate: (p) => 3700 - p }, firstVal: 3600 };
    const cpMod = loadModule('public/features/indicator_strategy/chain_protocol.js', {
        tvWidget: { activeChart: () => ({ getAllStudies: () => [{ id: 'ST1', name: 'S' }], _chartWidget: { model: () => ({ getStudyById: () => ({ properties: () => ({ styles: { childs: () => stylesMap } }) }) }) } }) },
    }).TVChainProtocol;
    const mkDisp = (v, pt) => { let val = v; return { childs: () => ({ display: { value: () => val, setValue: (nv) => { val = nv; } }, plottype: { value: () => pt } }) }; };
    const stylesMap = { tv_chain_start: mkDisp(4294967295, 'shape_cross'), tv_entry_short: mkDisp(4294967295, 'shape_triangle_down'), custom_line: mkDisp(4294967295, 'line') };
    const sb = loadModule('public/features/indicator_strategy/chain_overlay.js', {
        TVChainOverlayMath: ovMath, TVChainSpotlightDraw: spDraw, TVChainProtocol: cpMod, TVStudyDrawMath: mathMod,
        TVStrategyTesterBridge: { getActiveStrategyName: () => 'S', getBuffer: () => ({ targetSym: 'XAUUSD', targetRes: '5' }), resolveDisplayCurrency: () => 'USD' },
        StrategyEngine: { resultsByStrategy: new Map([['S', sim]]) },
        TVStudyDrawRenderer: { registerOverlay: (_k, h) => { capturedOv = h; }, ensureAttached: () => {}, requestRepaint: () => {} },
    });
    sb.TVChainOverlay.init();
    const scratch = { hitCount: 0, hits: [], stepSec: 300 };
    capturedOv.draw(ctx, axes, 600, 400, scratch, 0, (sc, x1, y1, x2, y2, tip, grp) => { sc.hits.push({ x1, y1, x2, y2, tip, grp }); sc.hitCount = sc.hits.length; }, false, 'XAUUSD', '5');
    // Overlapping entries C_A (3590) & C_B (3591) at t0 -> fanned side-by-side capsule with 2 individual clickable ov:p hitboxes (NO opaque `2` badge, NO ghost 56px zone at y=0)
    const entryHits = scratch.hits.filter((h) => h.grp.startsWith('ov:p:') && h.x1 < 120);
    assert.equal(entryHits.length, 2, '2 overlapping entries must fan out into 2 individual clickable ov:p hitboxes');
    assert.ok(Math.abs(((entryHits[1].x1 + entryHits[1].x2) - (entryHits[0].x1 + entryHits[0].x2)) * 0.5) >= 13, 'fanned hitboxes must be separated side-by-side');
    assert.equal(scratch.hits.some((h) => h.grp.startsWith('ov:') && h.y1 <= 0 && h.x1 <= 100 && h.x2 >= 100), false, 'ghost AboveBar 56px hitboxes must be gone');
    assert.equal(scratch.hits.filter((h) => h.grp.startsWith('ov:p:')).length, 4, '2 fanned entries + 2 distinct exits must each keep their own tight ov:p hitbox');
    assert.ok(arcs.some((a) => a.x === 140 && a.y === 120), 'distinct TP exit must draw at exact fill price');
    // Native plotshapes muted to DataWindow-only (8), line plot untouched, legend updated
    assert.equal(stylesMap.tv_chain_start.childs().display.value(), 8);
    assert.equal(stylesMap.tv_entry_short.childs().display.value(), 8);
    assert.equal(stylesMap.custom_line.childs().display.value(), 4294967295);
    assert.ok(cpMod.formatMarkerLegendText().includes('# Overlap'));
    // Hovering slot 0 then slot 1 MUST keep BOTH fanned hitboxes stationary (exact same x1/x2, zero hover shift/flicker loop!)
    capturedOv.onHoverGroup(entryHits[0].grp);
    const sHover0 = { hitCount: 0, hits: [], stepSec: 300 };
    capturedOv.draw(ctx, axes, 600, 400, sHover0, 0, (sc, x1, y1, x2, y2, tip, grp) => { sc.hits.push({ x1, y1, x2, y2, tip, grp }); sc.hitCount = sc.hits.length; }, false, 'XAUUSD', '5');
    const h0Entries = sHover0.hits.filter((h) => h.grp.startsWith('ov:p:') && h.x1 < 120);
    assert.equal(h0Entries.length, 2, 'hovering fanned slot 0 must keep both slot hitboxes');
    assert.equal(h0Entries[0].x1, entryHits[0].x1, 'slot 0 must not shift on hover');
    assert.equal(h0Entries[1].x1, entryHits[1].x1, 'slot 1 must not shift on hover');
    assert.equal(h0Entries[0].x2, h0Entries[1].x1, 'slot 0 and slot 1 hitboxes must meet cleanly without overlapping');
    capturedOv.onHoverGroup(entryHits[1].grp);
    const sHover1 = { hitCount: 0, hits: [], stepSec: 300 };
    capturedOv.draw(ctx, axes, 600, 400, sHover1, 0, (sc, x1, y1, x2, y2, tip, grp) => { sc.hits.push({ x1, y1, x2, y2, tip, grp }); sc.hitCount = sc.hits.length; }, false, 'XAUUSD', '5');
    const h1Entries = sHover1.hits.filter((h) => h.grp.startsWith('ov:p:') && h.x1 < 120);
    assert.equal(h1Entries.length, 2);
    assert.equal(h1Entries[0].x1, entryHits[0].x1);
    assert.equal(h1Entries[1].x1, entryHits[1].x1);
    // Clicking second fanned entry locks it cleanly; disabling restores native plots
    capturedOv.onClickGroup(entryHits[1].grp);
    assert.equal(sb.TVChainOverlay.setEnabled(false), false);
    assert.equal(stylesMap.tv_chain_start.childs().display.value(), 4294967295);
});

test('tester_math records BE_SPLIT / BE_SHIFT events and buildChainPoints + spotlight + card highlight exact clicked point', () => {
    const T = loadModule('public/features/indicator_strategy/tester_math.js').TVStrategyTesterMath;
    const M = loadModule('public/features/indicator_strategy/chain_overlay_math.js').TVChainOverlayMath;
    const spDraw = loadModule('public/features/indicator_strategy/chain_spotlight_draw.js').TVChainSpotlightDraw;
    const t0 = Date.UTC(2026, 11, 23, 7, 0);
    const res = T.simulateSignals('S', [
        { time: t0, action: 'SELL', chainId: 'TLTS_1', price: 3598.31, sl: 3641.55, tp: 3568.88, beTrigger: 3612.12, pivotTime: t0 - 600_000, tag: 'TL_TOUCH_SELL' },
        { time: t0 + 300_000, action: 'UPDATE_LEVEL', chainId: 'TLTS_1', beTrigger: 3593.83, tag: 'BE_TRIG_SPLIT' },
        { time: t0 + 600_000, action: 'UPDATE_TP', chainId: 'TLTS_1', sl: 3641.55, tp: 3598.31, beTrigger: 3602.68, tag: 'BE_TP_AT_START' },
        { time: t0 + 900_000, action: 'CLOSE', chainId: 'TLTS_1', price: 3598.31, tag: 'TL_BE_TP' },
    ], { symbol: 'DERIV:XAUUSD', contractSize: 100, pipUnit: 0.01, fixedLots: 0.01, spreadPips: 59, slippagePips: 70, commissionPerLot: 5, swapPerLotPerDay: 100, swapTzOffsetSec: 0 });
    assert.equal(res.closedChains.length, 1);
    assert.equal(res.closedChains[0].events.length, 2);
    // Exact trade vs fee breakdown: Gross = $0.00, Spread = $0.59, Slip = $1.40, Comm = $0.10, Swap = $0.00 (same day)
    const c0 = res.closedChains[0];
    assert.equal(c0.rawGrossPnL, 0);
    assert.equal(c0.spreadCost, 0.59);
    assert.equal(c0.slippageCost, 1.4);
    assert.equal(c0.commissionTotal, 0.1);
    assert.equal(c0.swapTotal, 0);
    assert.equal(c0.feesTotal, 2.09);
    assert.equal(c0.netPnL, -2.09);
    assert.equal(Number((res.summary.rawGrossPnL - res.summary.feesTotal).toFixed(2)), res.summary.netProfit);

    const idx = M.buildChainIndex(res, { maxLanes: 5 });
    const ch = idx.items[0];
    const pts = M.buildChainPoints(ch, '$');
    assert.deepEqual(Array.from(pts, (p) => p.kind), ['SETUP', 'SHORT', 'BE_SPLIT', 'BE_SHIFT', 'BE_EXIT']);
    assert.deepEqual(Array.from(pts, (p) => p.glyph), ['+', '▼', '●', '●', '●']);
    assert.deepEqual(Array.from(pts, (p) => p.idle), [false, true, false, false, true], 'idle chart shows only executed entries/exits');
    const beCard = M.buildChainCardModel(ch, '$', 3);
    assert.equal(beCard.selectedPoint.kind, 'BE_SHIFT');
    assert.ok(beCard.selectedPoint.role.includes('3602.68') && beCard.selectedPoint.role.includes('3598.31'));

    // Switching click from point 1 -> point 3 on same pinned chain updates spotlight callout instead of unpinning
    const drawnTexts = [];
    const ctx = {
        save() {}, restore() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
        quadraticCurveTo() {}, arc() {}, fill() {}, stroke() {}, fillText(t) { drawnTexts.push(String(t)); },
        setLineDash() {}, measureText: (t) => ({ width: String(t).length * 6 }),
        globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    };
    const fakeItems = [0, 1, 2, 3].map((i) => ({ index: i, value: [Math.floor((t0 + i * 300_000) / 1000), 3600, 3610, 3590, 3600] }));
    spDraw.drawSpotlight(ctx, {
        ch, M, sdMath: loadModule('public/features/study_draw/anchor_math.js').TVStudyDrawMath,
        ps: { priceToCoordinate: (p) => 3700 - p }, fv: 3600,
        ts: { indexToCoordinate: (i) => 100 + i * 40 }, items: fakeItems, stepSec: 300, lastIdx: 3,
        resolveXMs: (_ts, _items, _m, _s, _l, ms) => 100 + ((ms - t0) / 300_000) * 40,
        sx: 100, ex: 220, startClipped: false, endClipped: false, plotW: 600, railTop: 350,
        isDark: false, curSym: '$', fontBase: 'sans-serif', selectedPointIdx: 3, chainPoints: pts,
    });
    assert.ok(drawnTexts.some((t) => t.includes('BE ARMED (TP→ENTRY)') && t.includes('3602.68')), 'spotlight must draw callout pill for clicked point');
    assert.ok(drawnTexts.some((t) => t === 'BE HIT 07:10'), 'spotlight must mark exact BE HIT candle timestamp');
    assert.ok(drawnTexts.some((t) => t.startsWith('BE ARMED ')), 'BE level pill must say BE ARMED instead of ambiguous BE HIT');

    const cardNodes = new Map();
    const mk = (id) => ({ id, style: {}, className: '', innerHTML: '', textContent: '', setAttribute() {}, addEventListener() {}, appendChild(c) { cardNodes.set(c.id, c); }, classList: { toggle() {} } });
    const cardSb = loadModule('public/features/indicator_strategy/chain_inspector_card.js', {
        document: {
            head: mk('head'), body: mk('body'),
            getElementById: (id) => cardNodes.get(id) || null,
            createElement: () => mk('el'),
        },
        getComputedStyle: () => ({ position: 'relative' }),
    });
    cardSb.TVChainInspectorCard.renderCard(beCard, {
        pinned: true, isDark: false, railH: 60, paneBottom: 60, paneLeft: 40,
        clusterItems: [{ chKey: 'C1#1', ptIdx: 0, glyph: '▼', label: 'TLTS_1' }, { chKey: 'C2#2', ptIdx: 0, glyph: '▼', label: 'TLTS_2' }],
        clusterIdx: 0,
    });
    const cardEl = cardNodes.get(cardSb.TVChainInspectorCard.CARD_ID);
    assert.ok(cardEl && cardEl.innerHTML.includes('cc-pt') && cardEl.innerHTML.includes('BE ARMED (TP→ENTRY)'), 'inspector card must highlight selected point role');
    assert.ok(cardEl.innerHTML.includes('Trade ') && cardEl.innerHTML.includes('Fees ') && cardEl.innerHTML.includes('−$2.09') && cardEl.innerHTML.includes('@ 23 Dec 07:10'), 'inspector card must show separate trade vs fees and exact BE hit time');
    assert.ok(cardEl.innerHTML.includes('2 overlapping') && cardEl.innerHTML.includes('data-cc-act="pick"') && cardEl.innerHTML.includes('TLTS_2'), 'inspector card must show clickable chips for overlapping executions');

    // Fan-out layout & rich cluster chip labels for 2-3 overlapping points
    const items2 = [
        { chKey: 'C1#1', ch: { id: 'TLT_1', dir: 'LONG', netPnL: 12.4, outcome: 'TP' }, pt: { idx: 0, kind: 'LONG', glyph: '▲', color: '#059669', timeMs: t0, price: 3586.06 }, px: 100, py: 200 },
        { chKey: 'C2#2', ch: { id: 'TLTS_2', dir: 'SHORT', netPnL: -8.2, outcome: 'SL' }, pt: { idx: 1, kind: 'SL', glyph: '✕', color: '#dc2626', timeMs: t0 + 1000, price: 3585.5 }, px: 104, py: 202 },
    ];
    const cls = M.clusterIdleMarkers(items2, 11);
    assert.equal(cls.length, 1);
    assert.ok(cls[0].sig.includes('C1#1@0') && cls[0].sig.includes('C2#2@1'), 'cluster must carry stable sig');
    const fan = M.layoutClusterFan(cls[0], 3, 14, 600);
    assert.ok(fan && fan.slots.length === 2);
    assert.ok(Math.abs((fan.slots[1].fx - fan.slots[0].fx) - 14) < 0.01, 'fanned slots must be evenly spaced side-by-side');
    const chips = M.buildClusterChipItems(cls[0].items, '$');
    assert.equal(chips[0].label, 'BUY Entry · +$12.40');
    assert.equal(chips[1].label, 'SELL SL · −$8.20');
    assert.ok(chips[0].title.includes('TLT_1') && chips[0].title.includes('3586.06'));
    assert.equal(M.layoutClusterFan({ count: 4, items: [...items2, ...items2], px: 100, py: 200 }, 3, 14, 600), null, '4+ overlapping points stay collapsed as count badge');
    // Study deletion / eye-OFF must suppress rails & markers via getStudyChartState
    const cpGone = loadModule('public/features/indicator_strategy/chain_protocol.js', { tvWidget: { activeChart: () => ({ getAllStudies: () => [], _chartWidget: { model: () => ({ getStudyById: () => null }) } }) } }).TVChainProtocol;
    const goneSt = cpGone.getStudyChartState('S');
    assert.equal(goneSt.hasChart, true); assert.equal(goneSt.onChart, false); assert.equal(goneSt.visible, false);
    const cpHid = loadModule('public/features/indicator_strategy/chain_protocol.js', { tvWidget: { activeChart: () => ({ getAllStudies: () => [{ id: 'X', name: 'S' }], _chartWidget: { model: () => ({ getStudyById: () => ({ properties: () => ({ visible: { value: () => false } }) }) }) } }) } }).TVChainProtocol;
    assert.equal(cpHid.getStudyChartState('S').onChart, true);
    assert.equal(cpHid.getStudyChartState('S').visible, false);
});
