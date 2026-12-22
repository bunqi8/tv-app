import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadCore() {
    const sb = { window: null, console, Function, Object, Array, String, Boolean, RegExp, Math };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/local_folder_sync/sync_core.js'), 'utf8'), sb);
    return sb.TVLocalFolderSyncCore;
}

test('shouldScanDir and shouldScanFile ignore .git, pine, dotfiles, and non-JS files', () => {
    const core = loadCore();
    assert.equal(core.shouldScanDir('indicators'), true);
    assert.equal(core.shouldScanDir('strategies'), true);
    assert.equal(core.shouldScanDir('.git'), false);
    assert.equal(core.shouldScanDir('pine'), false);
    assert.equal(core.shouldScanDir('node_modules'), false);
    assert.equal(core.shouldScanFile('SMCEnchanced.js'), true);
    assert.equal(core.shouldScanFile('.DS_Store'), false);
    assert.equal(core.shouldScanFile('README.md'), false);
    assert.equal(core.shouldScanFile('foo.pine'), false);
});

test('parseScriptMeta extracts indicator/strategy metadata and flags syntax or one-sided strategies', () => {
    const core = loadCore();
    const ok = core.parseScriptMeta(`({ name: "Demo Ind", version: "1.2.0", metainfo: { id: "Demo_Ind@tv-basicstudies-1", description: "Demo Ind (v1.2.0)" } })`);
    assert.equal(ok.ok, true);
    assert.equal(ok.name, 'Demo Ind');
    assert.equal(ok.version, '1.2.0');
    assert.equal(ok.isStrategy, false);

    const bad = core.parseScriptMeta('({ name: broken syntax');
    assert.equal(bad.ok, false);

    const oneSided = core.parseScriptMeta('({ name: "Half Strat", main: function(){ this.strategy.buy(); } })');
    assert.equal(oneSided.ok, false);
});

test('diffFiles writes only changed files, skips identical/remote IDs, and keeps syntax errors isolated', () => {
    const core = loadCore();
    const codeA = `({ name: "Local A", version: "1.0.0", metainfo: { id: "Local_A@tv-basicstudies-1" } })`;
    const codeA2 = `({ name: "Local A", version: "1.1.0", metainfo: { id: "Local_A@tv-basicstudies-1" } })`;
    const codeB = `({ name: "Local B", version: "2.0.0", metainfo: { id: "Local_B@tv-basicstudies-1" } })`;
    const codeRemote = `({ name: "Remote X", metainfo: { id: "Remote_X@tv-basicstudies-1" } })`;
    const codeDefault = `({ name: "Default ST", metainfo: { id: "SuperTrend_Custom@tv-basicstudies-1" } })`;

    const existing = { 'Local A': codeA, 'Local B': codeB };
    const remote = { 'Remote X': { id: 'Remote_X@tv-basicstudies-1' } };
    const res = core.diffFiles([
        { relPath: 'indicators/A.js', code: codeA2, lastModified: 20, size: codeA2.length },
        { relPath: 'indicators/B.js', code: codeB, lastModified: 10, size: codeB.length },
        { relPath: 'indicators/R.js', code: codeRemote, lastModified: 10, size: codeRemote.length },
        { relPath: 'indicators/D.js', code: codeDefault, lastModified: 10, size: codeDefault.length },
        { relPath: 'indicators/Bad.js', code: '({ oops', lastModified: 10, size: 7 }
    ], existing, remote);

    assert.equal(res.changed.length, 1);
    assert.equal(res.changed[0].name, 'Local A');
    assert.equal(res.changed[0].existingName, 'Local A');
    assert.equal(res.skipped, 3);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].relPath, 'indicators/Bad.js');
});

test('diffFiles preserves existing *_Local_* metainfo.id so reload never removes studies from chart', () => {
    const core = loadCore();
    const stored = {
        'HH/LL Flow': '({ name: "HH/LL Flow", version: "6.1.0", metainfo: { id: "HH_LL_Flow_Local_12345@tv-basicstudies-1" } })'
    };
    const diskUpdated = '({ name: "HH/LL Flow", version: "6.2.0", metainfo: { id: "HH_LL_Flow@tv-basicstudies-1" } })';
    const res = core.diffFiles([{ relPath: 'indicators/HHLL.js', code: diskUpdated, lastModified: 30, size: diskUpdated.length }], stored, {});
    assert.equal(res.changed.length, 1);
    assert.equal(res.changed[0].id, 'HH_LL_Flow_Local_12345@tv-basicstudies-1');
    assert.ok(res.changed[0].code.includes('HH_LL_Flow_Local_12345@tv-basicstudies-1'));

    // Re-running with the saved code skips with 0 spurious writes!
    const storedAfter = { 'HH/LL Flow': res.changed[0].code };
    const res2 = core.diffFiles([{ relPath: 'indicators/HHLL.js', code: diskUpdated, lastModified: 30, size: diskUpdated.length }], storedAfter, {});
    assert.equal(res2.changed.length, 0);
    assert.equal(res2.skipped, 1);
});
