import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadModule() {
    const store = new Map();
    let setCalls = 0;
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { setCalls++; store.set(k, String(v)); },
        },
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const full = path.join(REPO, 'public/features/hover_price_scale/target_display_mode.js');
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: 'target_display_mode.js' });
    return { mod: ctx.TVTargetDisplayMode, store, getSetCalls: () => setCalls };
}

test('TVTargetDisplayMode defaults to dimmed, cycles cleanly, and deduplicates localStorage writes', () => {
    const { mod, store, getSetCalls } = loadModule();
    assert.equal(mod.getMode(), 'dimmed');
    assert.equal(mod.shouldMountTarget('dimmed', false, false), true);
    assert.equal(mod.shouldMountTarget('dimmed', false, true), true);
    assert.equal(mod.shouldMountTarget('nearest', false, false), false);
    assert.equal(mod.shouldMountTarget('nearest', true, false), true);
    assert.equal(mod.shouldMountTarget('all', false, true), true);

    let synced = 0;
    let refreshed = 0;
    const ui = {
        _getAllChartGroupEntries: () => [['1', { _groupVisKey: 'old' }]],
        syncNativeChartLines: () => { synced++; },
        _refreshOrderGroupHighlight: () => { refreshed++; },
    };

    assert.equal(mod.setMode('dimmed', ui), 'dimmed');
    assert.equal(getSetCalls(), 0, 'unchanged mode skips localStorage write');
    assert.equal(synced, 0);

    assert.equal(mod.cycleMode(ui), 'nearest');
    assert.equal(store.get(mod.STORAGE_KEY), 'nearest');
    assert.equal(synced, 1);
    assert.equal(refreshed, 1);

    assert.equal(mod.cycleMode(ui), 'all');
    assert.equal(mod.cycleMode(ui), 'dimmed');
    assert.equal(getSetCalls(), 3);
});

test('resolveTargetVisual renders dimmed hairlines softly while honoring hover, nearest, and all modes', () => {
    const { mod } = loadModule();
    const secDim = mod.resolveTargetVisual('dimmed', { baseOpacity: 0.68, isPrimary: false, isPendingOrd: false });
    assert.deepEqual({ op: secDim.opacity, hide: secDim.hideAxis, dim: secDim.isDimmedSecondary }, { op: 0.3, hide: true, dim: true });

    const pendDim = mod.resolveTargetVisual('dimmed', { baseOpacity: 0.68, isPrimary: false, isPendingOrd: true });
    assert.deepEqual({ op: pendDim.opacity, hide: pendDim.hideAxis, dim: pendDim.isDimmedSecondary }, { op: 0.24, hide: true, dim: true });

    const nearWin = mod.resolveTargetVisual('dimmed', { baseOpacity: 0.68, isPrimary: false, isNear: true });
    assert.deepEqual({ op: nearWin.opacity, hide: nearWin.hideAxis, w: nearWin.width }, { op: 1, hide: false, w: 2 });

    const nextWin = mod.resolveTargetVisual('dimmed', { baseOpacity: 0.68, isPrimary: false, isNext: true });
    assert.deepEqual({ op: nextWin.opacity, hide: nextWin.hideAxis }, { op: 0.95, hide: false });

    const allSec = mod.resolveTargetVisual('all', { baseOpacity: 0.68, isPrimary: false, isPendingOrd: false });
    assert.deepEqual({ op: allSec.opacity, hide: allSec.hideAxis, dim: allSec.isDimmedSecondary }, { op: 0.68, hide: false, dim: false });

    const nearHide = mod.resolveTargetVisual('nearest', { baseOpacity: 0.68, isPrimary: false });
    assert.deepEqual({ op: nearHide.opacity, hide: nearHide.hideAxis }, { op: 0, hide: true });

    const hovHide = mod.resolveTargetVisual('all', { baseOpacity: 1, hiddenByHover: true });
    assert.equal(hovHide.opacity, 0);
});
