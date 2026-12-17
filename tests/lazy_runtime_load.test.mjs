import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('duckdb-init.js does not auto-start DuckDB eagerly on tv:chartReady or 25s timer', () => {
    const src = fs.readFileSync(path.join(REPO, 'public/duckdb-init.js'), 'utf8');
    assert.match(src, /window\._tvStartDuckDB\s*=\s*function/);
    assert.doesNotMatch(src, /addEventListener\s*\(\s*['"]tv:chartReady['"]/);
    assert.doesNotMatch(src, /setTimeout\s*\(\s*\(\)\s*=>\s*window\._tvStartDuckDB\(\)/);
});

test('mt5_parquet.js skips DuckDB boot when resolveParquetFiles yields zero URLs and boots lazily when URLs exist', async () => {
    const src = fs.readFileSync(path.join(REPO, 'public/mt5_parquet.js'), 'utf8');
    let waitCalls = 0;
    const win = {
        ensureParquetLoaded: async () => null,
        _tvWaitForDuckDB: async () => { waitCalls++; return null; },
        db: null
    };
    const ctx = vm.createContext({
        window: win,
        globalThis: win,
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        performance: { now: () => 0 },
        console
    });
    vm.runInContext(src, ctx);
    win.MT5ParquetIndex.resolveParquetFiles = async () => ({ urls: [] });
    const emptyRes = await win.MT5ParquetIndex.queryBars('Srv', 'BTCUSD', '5', 100, 200);
    assert.equal(emptyRes, null);
    assert.equal(waitCalls, 0);

    win.MT5ParquetIndex.resolveParquetFiles = async () => ({ urls: ['https://example.test/a.parquet'] });
    const hitRes = await win.MT5ParquetIndex.queryBars('Srv', 'BTCUSD', '5', 100, 200);
    assert.equal(hitRes, null);
    assert.equal(waitCalls, 1);
});

test('Monaco Editor is excluded from Wave 2 boot and loaded on demand in custom_indicators_ui.js', () => {
    const loader = fs.readFileSync(path.join(REPO, 'public/app_loader.js'), 'utf8');
    assert.doesNotMatch(loader, /monaco-editor\/0\.39\.0/);
    const uiSrc = fs.readFileSync(path.join(REPO, 'public/custom_indicators_ui.js'), 'utf8');
    assert.match(uiSrc, /function ensureMonacoLoaded/);
    assert.doesNotMatch(uiSrc, /setTimeout\s*\(\s*\(\)\s*=>\s*\{[\s\S]{0,220}editor\.main/);
});
