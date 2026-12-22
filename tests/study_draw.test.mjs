import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadStudyDrawSandbox() {
    const sb = {
        window: null,
        console,
        Date,
        Math,
        Set,
        Map,
        WeakMap,
        WeakSet,
        Float64Array,
        Array,
        Object,
        Number,
        String,
        Boolean,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (fn) => fn()
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/anchor_math.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/scene_store.js'), 'utf8'), sb);
    return sb;
}

test('anchor_math binarySearchBarIndex maps exact, gap-interpolated, and median future offsets without weekend skew', () => {
    const sb = loadStudyDrawSandbox();
    const m = sb.TVStudyDrawMath;
    const t0 = 1700000000; // arbitrary Wed sec
    // 1m bars with a 2-day weekend gap between bar 9 and bar 10
    const items = [];
    for (let i = 0; i < 10; i++) items.push({ index: 100 + i, value: [t0 + i * 60] });
    const mon = t0 + 9 * 60 + 2 * 86400;
    for (let i = 0; i < 10; i++) items.push({ index: 110 + i, value: [mon + i * 60] });

    assert.equal(m.computeMedianBarStepSec(items, 32), 60);
    assert.equal(m.binarySearchBarIndex(items, t0 + 5 * 60), 105);
    assert.equal(m.binarySearchBarIndex(items, mon + 3 * 60), 113);
    // Midpoint across weekend gap interpolates cleanly to 109.5
    const midGap = t0 + 9 * 60 + 86400;
    assert.equal(m.binarySearchBarIndex(items, midGap, { interpolate: true }), 109.5);
    // Future timestamp uses median 60s step (NOT 2-day gap)
    assert.equal(m.binarySearchBarIndex(items, mon + 9 * 60 + 600), 129);
    // ms vs sec normalization works for both pre-2001 and modern timestamps
    assert.equal(m.normalizeSec(1700000000000), 1700000000);
    assert.equal(m.normalizeSec(1700000000), 1700000000);
});

test('anchor_math ring buffer stays O(1) bounded and overwrites oldest entries', () => {
    const sb = loadStudyDrawSandbox();
    const rb = sb.TVStudyDrawMath.createRingBuffer(4);
    rb.push(10); rb.push(20); rb.push(30); rb.push(40); rb.push(50);
    assert.equal(rb.length(), 4);
    assert.equal(rb.get(0), 50);
    assert.equal(rb.get(1), 40);
    assert.equal(rb.get(3), 20);
    assert.ok(Number.isNaN(rb.get(4)));
    rb.clear();
    assert.equal(rb.length(), 0);
});

test('scene_store isolates chart instances, blocks stale gen races, and FIFO-evicts oldest items', () => {
    const sb = loadStudyDrawSandbox();
    const store = sb.TVStudyDrawStoreFactory.createSceneStore();
    const cwA = { id: 'chartA' };
    const cwB = { id: 'chartB' };

    const g1 = store.beginGeneration(cwA, 'smc_1');
    assert.equal(store.setScene(cwA, 'smc_1', {
        lines: [
            { t1: 100, t2: 200, p1: 10, p2: 10 },
            { t1: 200, t2: 300, p1: 20, p2: 20 },
            { t1: 300, t2: 400, p1: 30, p2: 30 }
        ],
        linefills: [{ t1: 100, t2: 300, p1a: 10, p1b: 10, p2a: 20, p2b: 20, color: 'rgba(0,255,0,0.2)' }]
    }, { gen: g1, studyId: 'st1', symbol: 'NSE:NIFTY', resolution: 'D', caps: { lines: 2 } }).applied, true);

    assert.equal(store.getStats(cwA).lines, 2);
    assert.equal(store.getScenes(cwA)[0].lines[0].p1, 20); // kept newest 2!
    assert.equal(store.getStats(cwA).linefills, 1);
    assert.equal(store.getStats(cwB).totalItems, 0); // isolated chart!

    // Bump gen (e.g. input edit / symbol change) and reject stale update
    const g2 = store.beginGeneration(cwA, 'smc_1');
    assert.ok(g2 > g1);
    assert.equal(store.setScene(cwA, 'smc_1', { lines: [{ t1: 1, t2: 2, p1: 1, p2: 1 }] }, { gen: g1 }).applied, false);
    assert.equal(store.getStats(cwA).lines, 0);

    // Second instance on same chart never collides
    store.setScene(cwA, 'smc_2', { labels: [{ t: 500, price: 99, text: 'BOS' }] }, { studyId: 'st2' });
    assert.equal(store.deleteInstance(cwA, 'smc_1'), true);
    assert.equal(store.getStats(cwA).labels, 1);
    assert.equal(store.getStats(cwA).scenes, 1);
});

test('canvas_renderer paints bg linefills/boxes before fg lines/labels/tables and handles DPR cleanly', () => {
    const ops = [];
    const ctx = {
        canvas: { clientWidth: 800, clientHeight: 400, width: 1600, height: 800 },
        getTransform: () => ({ a: 2, d: 2 }),
        save: () => ops.push('save'),
        restore: () => ops.push('restore'),
        scale: () => ops.push('scale'),
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        fill: () => ops.push('fill'),
        stroke: () => ops.push('stroke'),
        fillRect: () => ops.push('fillRect'),
        strokeRect: () => ops.push('strokeRect'),
        setLineDash: () => {},
        measureText: (t) => ({ width: String(t).length * 6 }),
        fillText: (t) => ops.push('text:' + t),
        rect: () => {},
        roundRect: () => {},
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: ''
    };
    const items = [
        { index: 0, value: [1000] },
        { index: 1, value: [1060] },
        { index: 2, value: [1120] },
        { index: 3, value: [1180] }
    ];
    const pw = {
        containsMainSeries: () => true,
        state: () => ({
            model: () => ({
                mainSeries: () => ({
                    priceScale: () => ({ priceToCoordinate: (p) => 400 - p }),
                    firstValue: () => 100,
                    bars: () => ({ items: () => items }),
                    symbolInfo: () => ({ name: 'MCX:GOLDM' }),
                    interval: () => '1'
                }),
                timeScale: () => ({ indexToCoordinate: (i) => 100 + i * 20 }),
                allStudies: () => [{ id: 'st1' }]
            })
        })
    };
    const sb = loadStudyDrawSandbox();
    sb.document = { body: { classList: { contains: () => false }, getAttribute: () => '' } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/canvas_renderer.js'), 'utf8'), sb);

    const cw = { id: 'cw1' };
    const store = sb.TVStudyDrawStoreFactory.createSceneStore();
    store.setScene(cw, 'i1', {
        linefills: [{ t1: 1000, t2: 1180, p1a: 100, p1b: 100, p2a: 150, p2b: 150, color: 'rgba(0,128,0,0.2)' }],
        boxes: [{ t1: 1000, t2: 1120, top: 120, bottom: 100, bgColor: 'rgba(0,0,255,0.2)', borderColor: '#00f', text: 'OB' }],
        lines: [{ t1: 1000, t2: 1180, p1: 110, p2: 110, color: '#f00', style: 2 }],
        labels: [{ t: 1060, price: 115, text: 'BOS', style: 'none', color: '#089981' }],
        tables: [{ position: 'top_right', bgColor: '#fff', borderColor: '#ccc', rows: [[{ text: 'Trend' }, { text: 'Bull' }]] }]
    }, { studyId: 'st1', symbol: 'GOLDM', resolution: '1' });

    sb.TVStudyDrawRenderer.paintPaneLayer(pw, ctx, { pixelRatio: 2 }, cw, store, 'bg', 0);
    const bgEnd = ops.length;
    assert.ok(ops.includes('fill'));
    assert.ok(ops.includes('fillRect'));
    sb.TVStudyDrawRenderer.paintPaneLayer(pw, ctx, { pixelRatio: 2 }, cw, store, 'fg', 0);
    const fgOps = ops.slice(bgEnd);
    assert.ok(fgOps.includes('stroke'));
    assert.ok(fgOps.includes('text:OB'));
    assert.ok(fgOps.includes('text:BOS'));
    assert.ok(fgOps.includes('text:Trend'));
    assert.equal(fgOps.includes('scale'), false); // transform a=2 === pixelRatio 2
});

test('SmartDrawingPool diffs overrides, uses relative price epsilon, auto-attaches ownerStudyId, and clears on chart switch', async () => {
    const removed = [];
    const created = [];
    let seq = 0;
    const makeChart = (tag) => ({
        tag,
        createShape: (pt, opts) => { const id = `${tag}_s_${++seq}`; created.push({ id, pt, opts }); return Promise.resolve(id); },
        createMultipointShape: (pts, opts) => { const id = `${tag}_m_${++seq}`; created.push({ id, pts, opts }); return Promise.resolve(id); },
        removeEntity: (id) => removed.push(id)
    });
    const sb = {
        window: null, console, Map, Set, Object, Math, Number, String, Boolean, Array, Promise,
        localStorage: { getItem: () => null, setItem: () => {} },
        TVLocalStore: { getIndicators: () => ({}) }
    };
    sb.window = sb;
    const src = fs.readFileSync(path.join(ROOT, 'public/custom_indicators.js'), 'utf8');
    // Execute just the SmartDrawingPool IIFE at top of custom_indicators.js
    const iifeEnd = src.indexOf('window.isStrategyScript');
    vm.runInNewContext(src.slice(0, iifeEnd), sb);

    const pool = new sb.SmartDrawingPool();
    const ch1 = makeChart('c1');
    pool.sync([{ key: 'k1', type: 'single', point: { time: 100, price: 1.08500 }, options: { shape: 'text', text: 'A', overrides: { color: '#111' } } }], ch1, 'st_1');
    await Promise.resolve();
    assert.equal(created.length, 1);
    assert.equal(created[0].opts.ownerStudyId, 'st_1');

    // Same price & overrides -> zero churn
    pool.sync([{ key: 'k1', type: 'single', point: { time: 100, price: 1.08500 }, options: { shape: 'text', text: 'A', overrides: { color: '#111' } } }], ch1, 'st_1');
    await Promise.resolve();
    assert.equal(created.length, 1);

    // Sub-0.0001 FX move (1.08500 -> 1.08505) MUST update!
    pool.sync([{ key: 'k1', type: 'single', point: { time: 100, price: 1.08505 }, options: { shape: 'text', text: 'A', overrides: { color: '#111' } } }], ch1, 'st_1');
    await Promise.resolve();
    assert.equal(created.length, 2);
    assert.ok(removed.includes('c1_s_1'));

    // Override-only color change MUST update!
    pool.sync([{ key: 'k1', type: 'single', point: { time: 100, price: 1.08505 }, options: { shape: 'text', text: 'A', overrides: { color: '#f00' } } }], ch1, 'st_1');
    await Promise.resolve();
    assert.equal(created.length, 3);
    assert.ok(removed.includes('c1_s_2'));

    // Switching chart cleans old chart entities
    const ch2 = makeChart('c2');
    pool.sync([{ key: 'k1', type: 'single', point: { time: 100, price: 1.08505 }, options: { shape: 'text', text: 'A', overrides: { color: '#f00' } } }], ch2, 'st_2');
    await Promise.resolve();
    assert.ok(removed.includes('c1_s_3'));
    assert.equal(created[3].opts.ownerStudyId, 'st_2');
});

test('host_adapter convertLegacyShapes converts trend_line, rectangle, isLinefill, and text with exact offsets', () => {
    const sb = loadStudyDrawSandbox();
    sb.document = { body: { classList: { contains: () => false }, getAttribute: () => '' } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/canvas_renderer.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/host_adapter.js'), 'utf8'), sb);

    const sc = sb.TVStudyDraw.convertLegacyShapes([
        { type: 'multipoint', points: [{ time: 100, price: 10 }, { time: 200, price: 10, barOffset: 15 }], options: { shape: 'trend_line', overrides: { linecolor: '#089981', linestyle: 2, linewidth: 2 } } },
        { type: 'multipoint', points: [{ time: 100, price: 20 }, { time: 200, price: 10 }], options: { shape: 'rectangle', overrides: { backgroundColor: 'rgba(0,255,0,0.2)', drawBorder: false } } },
        { type: 'multipoint', isLinefill: true, points: [{ time: 100, price: 30 }, { time: 200, price: 20 }], options: { shape: 'rectangle', overrides: { backgroundColor: 'rgba(100,100,255,0.15)' } } },
        { type: 'single', point: { time: 150, price: 25 }, options: { shape: 'text', text: 'BOS', overrides: { textColor: '#f00', fontsize: 9, bold: true, fillBackground: false, drawBorder: false } } }
    ]);
    assert.equal(sc.lines.length, 1);
    assert.equal(sc.lines[0].off2, 15);
    assert.equal(sc.lines[0].style, 2);
    assert.equal(sc.boxes.length, 1);
    assert.equal(sc.boxes[0].borderColor, null);
    assert.equal(sc.linefills.length, 1);
    assert.equal(sc.linefills[0].p1a, 30);
    assert.equal(sc.linefills[0].p2a, 20);
    assert.equal(sc.labels.length, 1);
    assert.equal(sc.labels[0].text, 'BOS');
    assert.equal(sc.labels[0].interp, true);
});

test('SmartMoneyConcepts.js renders via TVStudyDraw with barOffset=20 and zero __smc_drawnShapeIds global', () => {
    const smcPath = path.resolve(ROOT, '../tradingview-indicators/indicators/SmartMoneyConcepts.js');
    if (!fs.existsSync(smcPath)) return;
    const sb = loadStudyDrawSandbox();
    sb.document = { body: { classList: { contains: () => false }, getAttribute: () => '' } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/canvas_renderer.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/host_adapter.js'), 'utf8'), sb);

    const chart = {
        symbol: () => 'MCX:GOLDM',
        resolution: () => '1',
        getAllStudies: () => [{ id: 'st_smc', name: 'Smart Money Concepts' }],
        _chartWidget: {
            paneWidgets: () => [{ _drawSources: () => {}, containsMainSeries: () => true, state: () => ({ model: () => null }) }],
            model: () => ({
                model: () => ({
                    mainSeries: () => ({ priceScale: () => ({ priceToCoordinate: (p) => p }), firstValue: () => 1 }),
                    timeScale: () => ({ indexToCoordinate: (i) => i }),
                    dataSourceForId: () => null,
                    allStudies: () => [{ id: () => 'st_smc' }]
                })
            })
        }
    };
    sb.tvWidget = { activeChart: () => chart };
    const indDef = vm.runInNewContext(fs.readFileSync(smcPath, 'utf8'), sb);
    const inst = new indDef.constructor();
    sb.TVStudyDraw.registerStudyMeta(inst, indDef);
    inst.times = [1000, 1060, 1120, 1180];
    inst.breakouts = [{ internal: false, bias: 'BULLISH', tag: 'BOS', level: 100, pivotTime: 1000, breakTime: 1180, bar: 3 }];
    inst.internalOrderBlocks = [{ barTime: 1060, barHigh: 105, barLow: 95, bias: 1 }];
    inst.fairValueGaps = [{ t1: 1060, baseT2: 1120, extBars: 3, top: 110, bottom: 102, bias: 1 }];
    inst.trailing = { top: 120, bottom: 90, barTime: 1000, lastTopTime: 1060, lastBottomTime: 1000 };
    inst._showInternalOB = true; inst._intObSize = 5;
    inst._showHighLowSwings = true; inst._showFvg = true; inst._showZones = true;
    inst.renderDrawings();

    assert.equal(sb.__smc_drawnShapeIds, undefined);
    const stats = sb.TVStudyDraw.getStats(chart);
    assert.ok(stats.lines >= 3);
    assert.ok(stats.boxes >= 5);
    assert.ok(stats.labels >= 3);
    inst.destroy();
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 0);
});

test('Multi-indicator visibility toggle restores scenes and prevents SMC/Fib studyId collision', async () => {
    const smcPath = path.resolve(ROOT, '../tradingview-indicators/indicators/SmartMoneyConcepts.js');
    if (!fs.existsSync(smcPath)) return;
    const sb = loadStudyDrawSandbox();
    sb.document = { body: { classList: { contains: () => false }, getAttribute: () => '' } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/canvas_renderer.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/host_adapter.js'), 'utf8'), sb);

    function makeSource(id, name, metaId, initialHidden = false) {
        let hidden = initialHidden;
        const propSubs = [];
        const evSubs = [];
        const src = {
            id: () => id,
            isVisible: () => !hidden,
            isSourceHidden: () => hidden,
            metaInfo: () => ({ id: metaId, name, description: name }),
            properties: () => ({
                visible: {
                    value: () => !hidden,
                    subscribe: (_owner, fn) => propSubs.push(fn),
                    unsubscribe: () => {}
                }
            }),
            onVisibilityChanged: () => ({
                subscribe: (_owner, fn) => evSubs.push(fn),
                unsubscribe: () => {}
            }),
            setHidden(v) {
                hidden = v;
                propSubs.forEach((fn) => fn(!v));
                evSubs.forEach((fn) => fn(!v));
            }
        };
        return src;
    }

    // Fib & Major Swing Fibs listed BEFORE SMC and currently HIDDEN — SMC MUST still bind to st_smc!
    const srcFib = makeSource('st_fib', 'Smart Money Concepts with Fib', 'Smart_Money_Concepts_with_Fib@tv-basicstudies-1', true);
    const srcMsf = makeSource('st_msf', 'SMC Major Swing Fibs', 'SMC_Major_Swing_Fibs@tv-basicstudies-1', true);
    const srcSmc = makeSource('st_smc', 'SMC', 'SmartMoneyConcepts@tv-basicstudies-1', false);
    const allSrcs = [srcFib, srcMsf, srcSmc];

    const chart = {
        symbol: () => 'DERIV:XAUUSD',
        resolution: () => '5',
        getAllStudies: () => allSrcs.map((s) => ({ id: s.id(), name: s.metaInfo().name, description: s.metaInfo().description })),
        _chartWidget: {
            paneWidgets: () => [{ _drawSources: () => {}, containsMainSeries: () => true, state: () => ({ model: () => null }) }],
            model: () => ({
                model: () => ({
                    mainSeries: () => ({ priceScale: () => ({ priceToCoordinate: (p) => p }), firstValue: () => 1 }),
                    timeScale: () => ({ indexToCoordinate: (i) => i }),
                    dataSourceForId: (id) => allSrcs.find((s) => s.id() === id) || null,
                    allStudies: () => allSrcs
                })
            })
        }
    };
    sb.tvWidget = { activeChart: () => chart };

    // 1. SmartMoneyConcepts.js MUST pick st_smc (visible), NOT st_fib/st_msf (hidden)!
    const smcDef = vm.runInNewContext(fs.readFileSync(smcPath, 'utf8'), sb);
    const smcInst = new smcDef.constructor();
    sb.TVStudyDraw.registerStudyMeta(smcInst, smcDef);
    smcInst.times = [1000, 1060, 1120, 1180];
    smcInst.breakouts = [{ internal: false, bias: 'BULLISH', tag: 'BOS', level: 100, pivotTime: 1000, breakTime: 1180, bar: 3 }];
    smcInst.renderDrawings();
    assert.equal(smcInst.getStudySourceInfo().id, 'st_smc');
    assert.equal(sb.TVStudyDraw.getStats(chart).visibleScenes, 1);

    // 2. Toggle st_smc HIDDEN -> VISIBLE: scene stays cached and flips visibility cleanly!
    srcSmc.setHidden(true);
    assert.equal(sb.TVStudyDraw.getStats(chart).visibleScenes, 0);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 1);
    srcSmc.setHidden(false);
    assert.equal(sb.TVStudyDraw.getStats(chart).visibleScenes, 1);

    // 3. Initially hidden study calls bindHidden -> toggling ON triggers renderDrawings() automatically!
    let fibRenders = 0;
    const fibInst = {
        renderDrawings() {
            fibRenders++;
            sb.TVStudyDraw.syncScene(this, chart, { lines: [{ t1: 1000, t2: 1180, p1: 10, p2: 10 }] }, { studyId: 'st_fib', source: srcFib });
        }
    };
    sb.TVStudyDraw.registerStudyMeta(fibInst, { name: 'Smart Money Concepts with Fib' });
    sb.TVStudyDraw.bindHidden(fibInst, chart, srcFib, 'st_fib');
    srcFib.setHidden(false);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(fibRenders, 1);
    assert.equal(sb.TVStudyDraw.getStats(chart).visibleScenes, 2);

    // 4. Deleting scene while hidden + toggling back ON auto-recovers via renderDrawings()!
    srcFib.setHidden(true);
    sb.TVStudyDraw.clearInstance(fibInst);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 1);
    srcFib.setHidden(false);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(fibRenders, 2);
    assert.equal(sb.TVStudyDraw.getStats(chart).visibleScenes, 2);

    // 5. host_adapter resolveStudyId picks exact match over substring collision
    const probe = {};
    sb.TVStudyDraw.registerStudyMeta(probe, { name: 'Smart Money Concepts' });
    const allWithExact = [
        { id: 'f1', name: 'Smart Money Concepts with Fib' },
        { id: 'm1', name: 'SMC Major Swing Fibs' },
        { id: 's1', name: 'Smart Money Concepts' }
    ];
    const probeChart = { ...chart, getAllStudies: () => allWithExact };
    const matched = sb.TVStudyDraw.syncScene(probe, probeChart, { lines: [{ t1: 1000, t2: 1180, p1: 1, p2: 1 }] }, {});
    assert.equal(matched, true);
    smcInst.destroy();
    sb.TVStudyDraw.destroyInstance(fibInst);
    sb.TVStudyDraw.destroyInstance(probe);
});

test('Global single-owner guard prevents duplicate scene/label stacking on hide/re-add and keeps distinct copies', async () => {
    const sb = loadStudyDrawSandbox();
    sb.document = { body: { classList: { contains: () => false }, getAttribute: () => '' } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/canvas_renderer.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/study_draw/host_adapter.js'), 'utf8'), sb);

    function makeSrc(id, name) {
        let hidden = false;
        const subs = [];
        return {
            id: () => id,
            isVisible: () => !hidden,
            isSourceHidden: () => hidden,
            properties: () => ({ visible: { value: () => !hidden, subscribe: (_o, fn) => subs.push(fn), unsubscribe: () => {} } }),
            onVisibilityChanged: () => ({ subscribe: (_o, fn) => subs.push(fn), unsubscribe: () => {} }),
            setHidden(v) { hidden = v; subs.slice().forEach((fn) => fn(!v)); }
        };
    }

    const srcA = makeSrc('st_a', 'Supertrend + HH/LL Flow Merged');
    const srcB = makeSrc('st_b', 'Supertrend + HH/LL Flow Merged');
    let liveSources = [srcA, srcB];
    const items = [{ index: 0, value: [1000, 1, 2, 1, 2] }, { index: 1, value: [1300, 1, 2, 1, 2] }];
    const drawn = [];
    const ctx = {
        canvas: { clientWidth: 600, clientHeight: 400, width: 600, height: 400 },
        getTransform: () => ({ a: 1 }),
        save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, fill() {}, stroke() {},
        fillText: (t) => drawn.push(t), measureText: (t) => ({ width: String(t).length * 6 }),
        setLineDash() {}, moveTo() {}, lineTo() {}, fillRect() {}, strokeRect() {}
    };
    const pw = {
        _drawSources: () => {}, containsMainSeries: () => true,
        state: () => ({
            model: () => ({
                mainSeries: () => ({ priceScale: () => ({ priceToCoordinate: (p) => 200 - p }), firstValue: () => 1, bars: () => ({ items: () => items }), symbolInfo: () => ({ name: 'XAUUSD' }), interval: () => '5' }),
                timeScale: () => ({ indexToCoordinate: (i) => 50 + i * 20 }),
                allStudies: () => liveSources
            })
        })
    };
    const chart = {
        symbol: () => 'XAUUSD', resolution: () => '5',
        getAllStudies: () => liveSources.map((s) => ({ id: s.id(), name: 'Supertrend + HH/LL Flow Merged' })),
        _chartWidget: { paneWidgets: () => [pw], model: () => ({ model: () => pw.state().model() }) }
    };

    // Simulate hide/re-add leaking 3 JS instances for the SAME studyId ('st_a') without destroy()
    let renders1 = 0, renders2 = 0, renders3 = 0;
    const i1 = { renderDrawings() { renders1++; sb.TVStudyDraw.syncScene(this, chart, { labels: [{ t: 1000, price: 10, text: 'SH', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', source: srcA }); } };
    const i2 = { renderDrawings() { renders2++; sb.TVStudyDraw.syncScene(this, chart, { labels: [{ t: 1000, price: 10, text: 'SH', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', source: srcA }); } };
    const i3 = { renderDrawings() { renders3++; sb.TVStudyDraw.syncScene(this, chart, { labels: [{ t: 1000, price: 10, text: 'SH', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', source: srcA }); } };
    i1.renderDrawings();
    i2.renderDrawings();
    i3.renderDrawings();

    // ONLY 1 scene (NOT 3!) must exist for st_a
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 1);
    assert.equal(sb.TVStudyDraw.getStats(chart).labels, 1);

    // Dead superseded i1 / i2 trying to sync via stale timer MUST be rejected!
    assert.equal(sb.TVStudyDraw.syncScene(i1, chart, { labels: [{ t: 1000, price: 10, text: 'SH', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', source: srcA }), false);
    assert.equal(sb.TVStudyDraw.syncScene(i2, chart, { labels: [{ t: 1000, price: 10, text: 'SH', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', source: srcA }), false);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 1);

    // Hide -> show wakes ONLY i3 (not superseded i1 / i2)
    srcA.setHidden(true);
    sb.TVStudyDraw.clearInstance(i3);
    srcA.setHidden(false);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(renders1, 1);
    assert.equal(renders2, 1);
    assert.equal(renders3, 2);

    // Legitimate 2nd copy with distinct studyId ('st_b') coexists cleanly!
    const iB = {};
    sb.TVStudyDraw.syncScene(iB, chart, { labels: [{ t: 1300, price: 12, text: 'HH', style: 'label_down', bgColor: '#089' }] }, { studyId: 'st_b', source: srcB });
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 2);

    // Verify canvas_renderer defense-in-depth directly: dedup same studyId, skip hidden, prune orphan
    const rawStore = sb.TVStudyDrawStoreFactory.createSceneStore();
    rawStore.setScene(chart._chartWidget, 'dup_1', { labels: [{ t: 1000, price: 10, text: 'OLD_DUP', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', symbol: 'XAUUSD', resolution: '5' });
    rawStore.setScene(chart._chartWidget, 'dup_2', { labels: [{ t: 1000, price: 10, text: 'NEW_DUP', style: 'label_down', bgColor: '#900' }] }, { studyId: 'st_a', symbol: 'XAUUSD', resolution: '5' });
    rawStore.setScene(chart._chartWidget, 'copy_b', { labels: [{ t: 1300, price: 12, text: 'COPY_B', style: 'label_down', bgColor: '#089' }] }, { studyId: 'st_b', symbol: 'XAUUSD', resolution: '5' });
    rawStore.setScene(chart._chartWidget, 'orphan', { labels: [{ t: 1000, price: 10, text: 'ORPHAN', style: 'label_down', bgColor: '#000' }] }, { studyId: 'st_gone', symbol: 'XAUUSD', resolution: '5' });
    liveSources = [srcA, srcB];
    srcA.setHidden(false);
    drawn.length = 0;
    sb.TVStudyDrawRenderer.paintPaneLayer(pw, ctx, { pixelRatio: 1 }, chart._chartWidget, rawStore, 'fg', 0);
    assert.deepEqual(drawn, ['NEW_DUP', 'COPY_B']);
    assert.equal(rawStore.getStats(chart._chartWidget).scenes, 2); // dup_1 & orphan pruned!

    srcA.setHidden(true);
    drawn.length = 0;
    sb.TVStudyDrawRenderer.paintPaneLayer(pw, ctx, { pixelRatio: 1 }, chart._chartWidget, rawStore, 'fg', 0);
    assert.deepEqual(drawn, ['COPY_B']); // hidden srcA skipped live!

    sb.TVStudyDraw.destroyInstance(i3);
    sb.TVStudyDraw.destroyInstance(iB);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 0);

    // Two identical copies omitting explicit studyId claim separate IDs (st_a, st_b) so destroying copy 2 preserves copy 1!
    const c1 = {}, c2 = {};
    sb.TVStudyDraw.registerStudyMeta(c1, { name: 'Supertrend + HH/LL Flow Merged' });
    sb.TVStudyDraw.registerStudyMeta(c2, { name: 'Supertrend + HH/LL Flow Merged' });
    sb.TVStudyDraw.syncScene(c1, chart, { labels: [{ t: 1000, price: 10, text: 'C1', style: 'label_down', bgColor: '#089' }] }, { name: 'Supertrend + HH/LL Flow Merged' });
    sb.TVStudyDraw.syncScene(c2, chart, { labels: [{ t: 1200, price: 12, text: 'C2', style: 'label_down', bgColor: '#c00' }] }, { name: 'Supertrend + HH/LL Flow Merged' });
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 2);
    sb.TVStudyDraw.destroyInstance(c2);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 1);
    sb.TVStudyDraw.destroyInstance(c1);
    assert.equal(sb.TVStudyDraw.getStats(chart).scenes, 0);
});
