import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadAvgEntryLine(extraGlobals = {}) {
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, Intl,
        ...extraGlobals
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const src = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/avg_entry_line.js'), 'utf8');
    vm.runInContext(src, ctx, { filename: 'avg_entry_line.js' });
    return ctx.TVAvgEntryLine;
}

test('computeAvgEntrySummary skips netting mode and single-position sides', () => {
    const mod = loadAvgEntryLine();
    const pos = [
        { ticket: '1', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3606.33 },
        { ticket: '2', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3599.33 }
    ];
    assert.equal(mod.computeAvgEntrySummary(pos, { currentSymbol: 'XAUUSD', executionMode: 'netting' }).lines.length, 0);
    assert.equal(mod.computeAvgEntrySummary([pos[0]], { currentSymbol: 'XAUUSD', executionMode: 'hybrid' }).lines.length, 0);
});

test('computeAvgEntrySummary matches 3 short XAUUSD fills and weights unequal lots', () => {
    const mod = loadAvgEntryLine();
    const short3 = [
        { ticket: '1', symbol: 'MT5:XAUUSD', type: 'SELL', lots: 0.01, open_price: 3606.33 },
        { ticket: '2', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3599.33 },
        { ticket: '3', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3574.15 },
        { ticket: '3', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3574.15 }, // duplicate ticket ignored
        { ticket: '__DRAFT__', symbol: 'XAUUSD', type: 'SELL', lots: 1, open_price: 3000 }, // draft ignored
        { ticket: '9', symbol: 'EURUSD', type: 'SELL', lots: 1, open_price: 1.08 } // other symbol ignored
    ];
    const sum = mod.computeAvgEntrySummary(short3, { currentSymbol: 'XAUUSD', executionMode: 'hybrid', decimals: 2 });
    assert.equal(sum.lines.length, 1);
    assert.equal(sum.lines[0].side, 'SELL');
    assert.equal(sum.lines[0].count, 3);
    assert.equal(sum.lines[0].lots, 0.03);
    assert.equal(Math.round(sum.lines[0].avgPrice * 100) / 100, 3593.27);
    assert.equal(sum.lines[0].label, 'AVG -0.03 · 3,593.27');

    const weighted = mod.computeAvgEntrySummary([
        { ticket: '10', symbol: 'XAUUSD', type: 'BUY', lots: 0.01, open_price: 3600 },
        { ticket: '11', symbol: 'XAUUSD', type: 'BUY', lots: 0.03, open_price: 3560 }
    ], { currentSymbol: 'XAUUSD', executionMode: 'hybrid', decimals: 2 });
    assert.equal(weighted.lines[0].avgPrice, 3570);
    assert.equal(weighted.lines[0].label, 'AVG +0.04 · 3,570.00');
});

test('hedge mode emits separate BUY/SELL lines and computes netBreakEven only when unbalanced', () => {
    const mod = loadAvgEntryLine();
    const hedged = [
        { ticket: '1', symbol: 'XAUUSD', type: 'BUY', lots: 0.02, open_price: 3600 },
        { ticket: '2', symbol: 'XAUUSD', type: 'BUY', lots: 0.02, open_price: 3610 }, // avg 3605 on 0.04
        { ticket: '3', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3590 },
        { ticket: '4', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3600 } // avg 3595 on 0.02
    ];
    const sum = mod.computeAvgEntrySummary(hedged, { currentSymbol: 'XAUUSD', executionMode: 'hedge', decimals: 2 });
    assert.equal(sum.lines.length, 2);
    assert.equal(sum.lines[0].label, 'AVG +0.04 · 3,605.00');
    assert.equal(sum.lines[1].label, 'AVG -0.02 · 3,595.00');
    // netBE = (0.04*3605 - 0.02*3595) / 0.02 = (144.2 - 71.9) / 0.02 = 3615
    assert.equal(Math.round(sum.netBreakEven.price * 100) / 100, 3615);
    assert.match(mod.formatTooltipText(sum), /Net BE \+0\.02B @ 3,615\.00/);

    const flat = [
        { ticket: '1', symbol: 'XAUUSD', type: 'BUY', lots: 0.02, open_price: 3600 },
        { ticket: '2', symbol: 'XAUUSD', type: 'SELL', lots: 0.02, open_price: 3610 }
    ];
    const flatSum = mod.computeAvgEntrySummary(flat, { currentSymbol: 'XAUUSD', executionMode: 'hedge', decimals: 2 });
    assert.equal(flatSum.lines.length, 0);
    assert.equal(flatSum.netBreakEven, null);
});

test('resolveAvgLineAlpha dims in tool mode and spotlights on hover', () => {
    const mod = loadAvgEntryLine();
    assert.equal(mod.resolveAvgLineAlpha(null, { isMobile: false, highlighted: false }), 0.55);
    assert.equal(mod.resolveAvgLineAlpha(null, { isMobile: false, highlighted: true }), 0.90);
    assert.equal(mod.resolveAvgLineAlpha({ active: true, toolActive: true }, { isMobile: false }), 0.40);
    assert.equal(mod.resolveAvgLineAlpha({ active: true, toolPlacing: true }, { isMobile: false }), 0.25);
    assert.equal(mod.resolveAvgLineAlpha({ active: true, toolActive: true }, { isMobile: true }), 0.30);
    assert.equal(mod.resolveAvgLineAlpha({ active: true, crosshairHold: true }, { isMobile: true }), 0.20);
});

test('drawInPane draws dashed line, balances save/restore, and skips overlapping badge', () => {
    const mod = loadAvgEntryLine({
        TradingEngine: { getExecutionMode: () => 'hybrid' },
        TVDraftOrderModes: { getCleanChartState: () => ({ active: false }) },
        innerWidth: 1440,
        matchMedia: () => ({ matches: false })
    });
    const ops = [];
    let saves = 0, restores = 0;
    const ctx = {
        canvas: { clientWidth: 800, clientHeight: 500, width: 800, height: 500 },
        globalAlpha: 1,
        save() { saves++; },
        restore() { restores++; },
        scale() {},
        beginPath() {},
        rect() {},
        clip() {},
        moveTo(x, y) { ops.push(['moveTo', x, y]); },
        lineTo(x, y) { ops.push(['lineTo', x, y]); },
        arcTo() {},
        closePath() {},
        setLineDash(d) { ops.push(['dash', ...d]); },
        stroke() { ops.push(['stroke']); },
        fill() {},
        measureText: (t) => ({ width: t.length * 6 }),
        fillText(t) { ops.push(['text', t]); }
    };
    const axes = {
        firstVal: 3600,
        ps: { priceToCoordinate: (p) => 200 + (3600 - p) * 2 }
    };
    const ui = {
        currentSymbol: 'XAUUSD',
        positions: [
            { ticket: '1', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3606.33 },
            { ticket: '2', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3599.33 },
            { ticket: '3', symbol: 'XAUUSD', type: 'SELL', lots: 0.01, open_price: 3574.15 }
        ],
        _getSymbolDecimals: () => 2,
        _getAllChartGroupEntries: () => [],
        _getLineCanvasHitMetrics: () => null
    };
    const drew = mod.drawInPane(ctx, null, axes, ui, 800, 500);
    assert.equal(drew, true);
    assert.equal(saves, restores);
    assert.ok(ops.some((o) => o[0] === 'dash' && o[1] === 4 && o[2] === 4));
    assert.ok(ops.some((o) => o[0] === 'text' && o[1] === 'AVG -0.03 · 3,593.27'));

    // Overlapping order pill nudges badge right (stays visible!) instead of hiding
    ops.length = 0;
    let badgeX = null;
    const origFillText = ctx.fillText;
    ctx.fillText = (t, x) => { badgeX = x; ops.push(['text', t]); };
    const overlapUi = {
        ...ui,
        _getAllChartGroupEntries: () => [['1', { posLine: { _tvGroupOpacity: 1 } }]],
        _getLineCanvasHitMetrics: () => ({ cache: { left: 4, right: 140, top: 200, bottom: 228, _tvTargetRight: 165 } })
    };
    assert.equal(mod.drawInPane(ctx, null, axes, overlapUi, 800, 500), true);
    assert.ok(ops.some((o) => o[0] === 'dash' && o[1] === 4));
    assert.ok(ops.some((o) => o[0] === 'text' && o[1] === 'AVG -0.03 · 3,593.27'));
    assert.ok(badgeX > 165, `expected badge shifted right of _tvTargetRight (165), got ${badgeX}`);
    ctx.fillText = origFillText;

    // Tiny pane width with no horizontal room left skips only the badge (line still draws)
    assert.equal(mod.findClearBadgeX(overlapUi, 8, 204, 150, 17, 250), -1);
    assert.equal(saves, restores);
});
