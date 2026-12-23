import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Promise, Object, RegExp,
        setTimeout, clearTimeout, ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

test('TVStrategyRunCache: O(1) LRU eviction, visual-input exclusion, and default-normalized hash', async () => {
    const { TVStrategyRunCache: RC } = loadMod('public/features/indicator_strategy/run_cache.js');
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_showLines', group: 'Clean UI' }), true);
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_pastCount', group: 'Clean UI' }), true);
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_execMode', group: 'Strategy' }), true);
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_maxOverlap', group: 'Strategy' }), true);
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_length', group: 'Trendlines' }), false);
    assert.equal(RC.isVisualOrSimOnlyInput({ id: 'in_mult', group: 'Trendlines' }), false);

    const defs = [
        { id: 'in_length', defval: 14, group: 'Trendlines' },
        { id: 'in_showLines', defval: false, group: 'Clean UI' },
        { id: 'in_execMode', defval: 'Sequential', group: 'Strategy' },
    ];
    const hEmpty = RC.extractSignalInputsHash(defs, {});
    const hDefaults = RC.extractSignalInputsHash(defs, { in_length: 14, in_showLines: true, in_execMode: 'Overlapping' });
    const hDiffLen = RC.extractSignalInputsHash(defs, { in_length: 20 });
    assert.equal(hEmpty, hDefaults, 'visual/exec inputs and default values must share exact same hash');
    assert.notEqual(hEmpty, hDiffLen, 'changing lookback must change signal hash');

    // Policy key ignores non-bar sizing/exec fields
    assert.equal(RC.policyKey({ tpMode: 'auto', slMode: 'auto', allowConcurrentChains: false }), RC.policyKey({ tpMode: 'auto', slMode: 'auto', allowConcurrentChains: true }));
    assert.notEqual(RC.policyKey({ tpMode: 'auto' }), RC.policyKey({ tpMode: 'manual', tpRr: 4 }));

    // Bounded LRU by maxEntries & maxTotalSignals
    const cache = RC.createRunCache({ maxEntries: 2, maxTotalSignals: 15000 });
    assert.equal(cache.set('k1', { signals: new Array(6000).fill(0) }), true);
    assert.equal(cache.set('k2', { signals: new Array(6000).fill(0) }), true);
    assert.ok(cache.get('k1'), 'touch k1 so k2 becomes oldest');
    assert.equal(cache.set('k3', { signals: new Array(6000).fill(0) }), true);
    assert.equal(cache.get('k2'), null, 'k2 must be evicted as LRU');
    assert.ok(cache.get('k1') && cache.get('k3'));
    assert.equal(cache.stats().totalSignals, 12000);
    assert.equal(cache.set('huge', { signals: new Array(20000).fill(0) }), false);

    // Quick metadata lookup without reading bars
    const sig = await RC.getQuickCacheSig({
        getCacheMeta: async () => [
            { broker: 'MT5@DERIV-DEMO', symbol: 'XAUUSD', res: '1', barCount: 5560685, latestMs: 1798006500000 },
        ],
    }, 'DERIV:XAUUSD', '5', 'MT5@DERIV-DEMO');
    assert.deepEqual({ ...sig }, { broker: 'MT5@DERIV-DEMO', barCount: 5560685, endMs: 1798006500000 });
});

test('strategy_settings & tester_bridge: TF switch cancels busy run, syncs chart, skips visual rerun, and hits O(1) run cache', () => {
    const ssSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/strategy_settings.js'), 'utf8');
    const tbSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(ssSrc.includes('switchChart: true'), 'TF dropdown change must switch active chart to match strategy TF');
    assert.ok(ssSrc.includes("root.TVHistJumpWindow.clear(ch, { restoreRange: false })"), 'Go TF button must clear active hist jump window before switching TF');
    assert.ok(ssSrc.includes('if (signalInputsChanged)'), 'visual/exec-only inputs must skip full 5.5M bar rerun');
    assert.ok(ssSrc.includes('bypassCache: true'), 'explicit Run All Cached button must bypass LRU cache');
    assert.ok(tbSrc.includes('buf.aborted = true; buf.cachedBusy = false;'), 'force/TF switch must cancel in-flight run instead of dropping silently');
    assert.ok(tbSrc.includes('rc.getQuickCacheSig(') && tbSrc.includes('rc.get(cacheKey)'), 'tester_bridge must check O(1) run cache before DuckDB');
    assert.ok(tbSrc.includes('hit.signals.slice()') && tbSrc.includes('headSorted.slice()'), 'tester_bridge must clone cached arrays before merging live tail');
    assert.ok(tbSrc.includes('buf._tailDirty'), 'tester_bridge must preserve live-tail recalc across debounced chart ticks');
    assert.ok(tbSrc.split('\n').length <= 800, 'tester_bridge.js must stay within 800-line ceiling');
});

test('TVStrategyRunCache.mergeLiveTail appends only signals strictly after snapshot endMs and preserves dedup/order', () => {
    const { TVStrategyRunCache: RC } = loadMod('public/features/indicator_strategy/run_cache.js');
    const dk = (s) => `${s.time}|${s.action}|${s.chainId || ''}`;
    const headless = [
        { time: 1000, action: 'BUY', chainId: 'A' },
        { time: 2000, action: 'CLOSE', chainId: 'A' },
    ];
    const signals = headless.slice();
    const seen = new Set(signals.map(dk));
    const chartSignals = [
        { time: 1500, action: 'SELL', chainId: 'OLD_DRIFT' }, // <= endMs -> must NOT contaminate
        { time: 2000, action: 'CLOSE', chainId: 'A' },        // == endMs -> must NOT duplicate
        { time: 3000, action: 'SELL', chainId: 'LIVE_2' },
        { time: 2500, action: 'SELL', chainId: 'LIVE_1' },    // out of order -> must sort
        { time: 3000, action: 'SELL', chainId: 'LIVE_2' },    // dup -> skip
    ];
    const added = RC.mergeLiveTail(signals, seen, chartSignals, 2000, dk);
    assert.equal(added, 2);
    assert.equal(headless.length, 2, 'pure headless array must remain unmutated');
    assert.deepEqual(signals.map((s) => `${s.time}:${s.chainId}`), ['1000:A', '2000:A', '2500:LIVE_1', '3000:LIVE_2']);
    assert.equal(RC.mergeLiveTail(signals, seen, chartSignals, 0, dk), 0, 'invalid endMs must append nothing');
});
