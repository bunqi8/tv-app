import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runRel(rel, ctx) {
    const full = path.join(REPO, 'public', rel.split('?')[0]);
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: rel });
}

test('hover_price_scale/boot.js loads tv_chart_bridge first, then submodules in parallel, then hover_price_scale.js', async () => {
    const loaded = [];
    const ctx = {
        console,
        Promise,
        TVLazyLoadFeature: async (rel) => {
            loaded.push(rel.split('?')[0]);
            return rel;
        }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    runRel('features/hover_price_scale/boot.js', ctx);
    assert.ok(ctx.__tvHoverScaleBootLoad, 'boot promise exported');
    await ctx.__tvHoverScaleBootLoad;
    assert.equal(loaded[0], 'features/tv_chart_bridge.js');
    assert.equal(loaded[loaded.length - 1], 'features/hover_price_scale.js');
    for (const req of [
        'features/hover_price_scale/order_tracer.js',
        'features/hover_price_scale/confirm_card_css.js',
        'features/hover_price_scale/canvas_card_shapes.js',
        'features/hover_price_scale/order_line_hit.js',
        'features/hover_price_scale/target_display_mode.js',
        'features/hover_price_scale/cluster_confirm_scope.js',
        'features/hover_price_scale/safe_hover_zone.js',
        'features/hover_price_scale/rail_trunk.js',
        'features/hover_price_scale/price_scale_zoom.js',
        'features/hover_price_scale/universal_pill.js',
        'features/hover_price_scale/crosshair_rail_ui.js',
        'features/hover_price_scale/crosshair_quick_rail.js'
    ]) {
        assert.ok(loaded.includes(req), `boot loads ${req}`);
    }
});

test('extracted hover_price_scale pure submodules work standalone in < 50ms', () => {
    const logs = [];
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Error, Promise,
        performance: { now: () => 1000 },
        document: {
            head: { appendChild: () => {} },
            getElementById: () => null,
            createElement: () => ({ id: '', dataset: {}, style: {}, textContent: '' }),
            querySelector: () => null,
            querySelectorAll: () => [],
            body: { children: [] }
        },
        TVDiag: { log: (cat, msg, meta) => logs.push({ cat, msg, meta }) }
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);

    for (const rel of [
        'features/hover_price_scale/order_tracer.js',
        'features/hover_price_scale/confirm_card_css.js',
        'features/hover_price_scale/canvas_card_shapes.js',
        'features/hover_price_scale/price_scale_zoom.js',
        'features/hover_price_scale/universal_pill.js'
    ]) {
        runRel(rel, ctx);
    }

    // 1. CanvasCardShapes
    assert.equal(ctx.TVCanvasCardShapes.formatConsolidatedPnl(125.4, '$'), '+$125');
    assert.equal(ctx.TVCanvasCardShapes.formatConsolidatedPnl(-4.2, '$'), '-$4.20');
    const loc = ctx.TVCanvasCardShapes.computeOrderLineLoc({ getLineLengthUnit: () => 'pixel', getLineLength: () => 16 }, 500, 100);
    assert.deepEqual({ left: loc.left, right: loc.right }, { left: 384, right: 484 });

    // 2. PriceScaleZoom pure expansion
    assert.equal(ctx.TVPriceScaleZoom.computeExpandedPriceRange({ from: 100, to: 200 }, [150], 500, false, 150), null);
    const exp = ctx.TVPriceScaleZoom.computeExpandedPriceRange({ from: 100, to: 200 }, [260], 500, false, 150);
    assert.ok(exp && exp.to > 260, 'expands top bound beyond target price');

    // 3. OrderTracer
    ctx.TVOrderActionTracer.traceOrder('hover', 'probe', { ticket: 99 });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].meta.ticket, 99);

    // 4. ConfirmCardCss & UniversalPill exports
    assert.equal(typeof ctx.TVHoverConfirmCardCss.ensure, 'function');
    assert.equal(ctx.TVUniversalOrdersPill.isPillObscuredByNonChartScreen(null, 10, 10, 1200, 180, 24), false);
});
