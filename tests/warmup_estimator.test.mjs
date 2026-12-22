import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WE = require('../public/features/indicator_strategy/warmup_estimator.js');
const CR = require('../public/features/indicator_strategy/tv_chunk_recorder.js');

const LOCAL_STRATS = '/mac/tv/local-indicators/strategies';

test('estimateStrategyWarmup detects pivot×2, recursive EMA convergence, and ignores non-window inputs', () => {
    const tlbSrc = `({
        metainfo: { inputs: [
            { id: "in_length", name: "Swing Detection Lookback", defval: 14, type: "integer" },
            { id: "in_mult", name: "Slope Multiplier", defval: 1.0, type: "float" },
            { id: "in_maxOverlap", name: "Max Overlapping Setups", defval: 5, type: "integer" },
            { id: "in_pastCount", name: "Historical Setups Shown (40K)", defval: 2500, type: "integer" },
            { id: "in_showLines", name: "Show Original Indicator", defval: false, type: "bool" }
        ] },
        constructor: function () { this.main = function () { if (barIdx >= 2 * length) return 1; var prevAtr = 1; }; }
    })`;
    const w14 = WE.estimateStrategyWarmup(tlbSrc);
    assert.equal(w14.minBars, 28);
    assert.equal(w14.recommendedBars, 56);
    assert.match(w14.reason, /2× pivot/);

    // Dynamically scales when user changes input value
    const w50 = WE.estimateStrategyWarmup(tlbSrc, { in_length: 50 });
    assert.equal(w50.minBars, 100);
    assert.equal(w50.recommendedBars, 200);

    // Ignores Max Iteration Steps (1000) and Over Bought Level (60)
    const stSrc = `({
        metainfo: { inputs: [
            { id: "in_0", name: "ATR Length", defval: 10, type: "integer" },
            { id: "in_2", name: "Over Bought Level 1", defval: 60, type: "integer" },
            { id: "in_6", name: "Maximum Iteration Steps", defval: 1000, type: "integer" }
        ] },
        constructor: function () { this.main = function () { var prevAtr = 1; }; }
    })`;
    const wSt = WE.estimateStrategyWarmup(stSrc);
    assert.equal(wSt.minBars, 10);
    assert.equal(wSt.recommendedBars, 50);

    // Strips duplicate "(200) (200)" from reason label
    const emaSrc = `({
        metainfo: { inputs: [{ id: "lenTrend", name: "Trend EMA (200)", defval: 200, type: "integer" }] },
        constructor: function () { this.main = function () { return PineJS.Std.ema(x, 200, ctx); }; }
    })`;
    const wEma = WE.estimateStrategyWarmup(emaSrc);
    assert.equal(wEma.minBars, 200);
    assert.equal(wEma.recommendedBars, 600);
    assert.ok(!wEma.reason.includes('(200) (200)'));
});

test('estimateStrategyWarmup respects disabled paired MA Enable toggles and evaluates loaded bars', () => {
    const srSrc = `({
        metainfo: { inputs: [
            { id: "in_5", name: "Loopback Period", defval: 100, type: "integer" },
            { id: "in_9", name: "MA 2 Enable", defval: false, type: "bool" },
            { id: "in_10", name: "MA 2 Length", defval: 200, type: "integer" }
        ] }
    })`;
    assert.equal(WE.estimateStrategyWarmup(srSrc).minBars, 100);
    assert.equal(WE.estimateStrategyWarmup(srSrc, { in_9: true }).minBars, 200);

    const w = { minBars: 200, recommendedBars: 600, reason: 'Trend EMA (200)' };
    assert.equal(WE.evaluateLoadedBars(w, 0).level, 'idle');
    assert.equal(WE.evaluateLoadedBars(w, 120).level, 'bad');
    assert.equal(WE.evaluateLoadedBars(w, 300).level, 'warn');
    assert.equal(WE.evaluateLoadedBars(w, 1000).level, 'ok');
    assert.equal(CR.estimateWarmupBars(srSrc, { in_9: true }), 220);
});

test('warmup_estimator computes sane bounds across all local strategies when available', () => {
    if (!fs.existsSync(LOCAL_STRATS)) return;
    const files = fs.readdirSync(LOCAL_STRATS).filter((f) => f.endsWith('.js'));
    assert.ok(files.length >= 1);
    for (const f of files) {
        const src = fs.readFileSync(path.join(LOCAL_STRATS, f), 'utf8');
        const w = WE.estimateStrategyWarmup(src);
        assert.ok(w.minBars >= 10 && w.minBars <= 500, `${f} minBars=${w.minBars}`);
        assert.ok(w.recommendedBars >= w.minBars && w.recommendedBars <= 1000, `${f} rec=${w.recommendedBars}`);
        assert.ok(w.reason.length > 0);
    }
});

test('strategy UI wires dynamic warmup pill and index.js loads warmup_estimator.js', () => {
    const idxSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/index.js'), 'utf8');
    assert.ok(idxSrc.includes('warmup_estimator.js?v='));
    const spuiSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_panel_ui.js'), 'utf8');
    assert.ok(spuiSrc.includes('id="tvss-warmup-pill"'));
    const ssSrc = fs.readFileSync(path.resolve('public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    assert.ok(ssSrc.includes('TVWarmupEstimator'));
});
