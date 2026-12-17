import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('custom_indicators.js wraps all study renderDrawings/destroy to stop hidden churn and timer leaks', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/custom_indicators.js'), 'utf8');
    assert.match(src, /_tvRenderGuarded/);
    assert.match(src, /clearInterval\(instance\._heartbeatInterval\)/);
    assert.match(src, /document\.hidden/);
});

test('main.js enforces disableUndo defaults on programmatic shapes and debounces onAutoSaveNeeded', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/main.js'), 'utf8');
    assert.match(src, /_tvDisableUndoGuarded/);
    assert.match(src, /disableUndo:\s*true/);
    assert.match(src, /_autoSaveTimer\s*=\s*setTimeout/);
    assert.doesNotMatch(src, /widget\.subscribe\('onAutoSaveNeeded',\s*\(\)\s*=>\s*\{\s*console\.log/);
});

test('datafeed.js window._tvPruneBarsCache evicts oldest keys and caps oversized bar series', () => {
    const dfSrc = fs.readFileSync(path.join(REPO, 'public/datafeed.js'), 'utf8');
    assert.match(dfSrc, /function pruneBarsCache/);
    // Evaluate pruneBarsCache snippet directly in Node VM without booting full Datafeed
    const match = dfSrc.match(/const _barsCacheOrder = \[\];[\s\S]*?function pruneBarsCache[\s\S]*?\n\}/);
    assert.ok(match, 'pruneBarsCache helper present');
    const win = { _barsCache: {} };
    vm.runInNewContext(`${match[0]}\nwindow._tvPruneBarsCache = pruneBarsCache;`, { window: win });
    for (let i = 1; i <= 10; i++) {
        const k = `SYM${i}_5`;
        win._barsCache[k] = new Array(i === 10 ? 300 : 10).fill({ time: i });
        win._tvPruneBarsCache(k, 8, 50);
    }
    assert.equal(Object.keys(win._barsCache).length, 8);
    assert.equal(win._barsCache['SYM1_5'], undefined);
    assert.equal(win._barsCache['SYM2_5'], undefined);
    assert.equal(win._barsCache['SYM10_5'].length, 50);
});

test('flight_recorder.js, hover_price_scale.js, and paper_accounts.js bound long-running background churn', () => {
    const fr = fs.readFileSync(path.join(REPO, 'public/flight_recorder.js'), 'utf8');
    assert.match(fr, /TIMELINE_MAX_ITEMS\s*=\s*360/);
    assert.match(fr, /usedMB\s*>=\s*950/);
    const hpsUop = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale/universal_pill.js'), 'utf8');
    assert.match(hpsUop, /_tvUopBodyObs\.disconnect\(\)/);
    const pa = fs.readFileSync(path.join(REPO, 'public/features/paper_accounts.js'), 'utf8');
    assert.match(pa, /document\.hidden\s*&&\s*!engine\.isTabPaperMode\(\)/);
});

test('O(1) bounds enforced across study annotations, strategy trades, replay buffers, quote maps & canvas draw loop', () => {
    const ci = fs.readFileSync(path.join(REPO, 'public/custom_indicators.js'), 'utf8');
    assert.match(ci, /_capStudyArrs/);
    assert.match(ci, /_tvMainCapped/);

    const ps = fs.readFileSync(path.join(REPO, 'public/preseeded_indicators.js'), 'utf8');
    assert.match(ps, /this\._vrEv\.unsubscribe\(this\)/);
    assert.match(ps, /this\._destEv\.unsubscribe\(this\)/);
    assert.match(ps, /bu_ob_boxes\.pop/);

    const se = fs.readFileSync(path.join(REPO, 'public/strategy_engine.js'), 'utf8');
    assert.match(se, /barIndex <= this\.barIndex/);
    assert.match(se, /this\.rawTrades\.length > 5500/);

    const br = fs.readFileSync(path.join(REPO, 'public/features/bar_replay.js'), 'utf8');
    assert.match(br, /_exitReleaseTimer/);
    assert.match(br, /window\._tvPruneBarsCache/);
    assert.match(br, /this\._capturedCacheEntries\.size > 8/);

    const df = fs.readFileSync(path.join(REPO, 'public/datafeed.js'), 'utf8');
    assert.match(df, /function pruneLastBarMap/);
    const lbm = df.match(/const _lastBarOrder = \[\];[\s\S]*?function pruneLastBarMap[\s\S]*?\n\}/);
    assert.ok(lbm, 'pruneLastBarMap present');
    const win = { _tvLastBar: {} };
    vm.runInNewContext(`${lbm[0]}\nwindow._tvPruneLastBar = pruneLastBarMap;`, { window: win });
    for (let i = 1; i <= 30; i++) {
        win._tvLastBar[`K${i}`] = { time: i };
        win._tvPruneLastBar(`K${i}`, 24);
    }
    assert.equal(Object.keys(win._tvLastBar).length, 24);
    assert.equal(win._tvLastBar.K1, undefined);

    const mt5 = fs.readFileSync(path.join(REPO, 'public/mt5_api.js'), 'utf8');
    assert.match(mt5, /this\._liveQuotesBySymbol\.size > 150/);
    const fy = fs.readFileSync(path.join(REPO, 'public/fyers_api.js'), 'utf8');
    assert.match(fy, /this\._quotesCache\.size > 150/);

    const hps = fs.readFileSync(path.join(REPO, 'public/features/hover_price_scale.js'), 'utf8');
    assert.match(hps, /pw\._tvSkipSet/);
    assert.match(hps, /pw\._tvRankMap/);
});

test('cross-tab localStorage IPC deduper & debouncing curb idle PartitionAlloc Tag 14 growth', () => {
    const fr = fs.readFileSync(path.join(REPO, 'public/flight_recorder.js'), 'utf8');
    assert.match(fr, /installLsDedup/);
    assert.match(fr, /__tvLsWriteStats/);
    assert.match(fr, /_schedulePersist\('errors'/);

    const store = new Map();
    const nativeWrites = [];
    class FakeStorage {
        getItem(k) { return store.has(k) ? store.get(k) : null; }
        setItem(k, v) { nativeWrites.push(String(k)); store.set(String(k), String(v)); }
    }
    const localStorage = new FakeStorage();
    const ctx = {
        Storage: FakeStorage,
        window: { localStorage },
        localStorage
    };
    ctx.window.window = ctx.window;
    const dedupMatch = fr.match(/\(function installLsDedup\(\)[\s\S]*?\)\(\);/);
    assert.ok(dedupMatch, 'installLsDedup present');
    vm.runInNewContext(dedupMatch[0], ctx);
    ctx.localStorage.setItem('k1', 'same_val');
    ctx.localStorage.setItem('k1', 'same_val');
    ctx.localStorage.setItem('k1', 'same_val');
    assert.equal(nativeWrites.length, 1);
    assert.equal(ctx.window.__tvLsWriteStats.writes, 1);
    assert.equal(ctx.window.__tvLsWriteStats.skipped, 2);

    const pa = fs.readFileSync(path.join(REPO, 'public/features/paper_accounts.js'), 'utf8');
    assert.match(pa, /_lastTickHotLsAt/);
    assert.match(pa, /_lastPresenceSig/);

    const mt5 = fs.readFileSync(path.join(REPO, 'public/mt5_api.js'), 'utf8');
    assert.match(mt5, /_saveAccountsCache/);
});
