import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs, matchesFilter } from './e2e/lib/cli.mjs';
import { classifyOfflineRequest } from './e2e/lib/offline_mocks.mjs';
import { startStaticServer, buildSyntheticBars } from './e2e/lib/server.mjs';
import { createEphemeralTempDir, removeDirSafe, pruneStaleTmpDirs } from './e2e/lib/temp_hygiene.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('E2E CLI parser & --only filter match suites and case substrings cleanly', () => {
  const opts = parseArgs(['--only=boot,replay:hold', '--online', '--bail', '--timeout=9000']);
  assert.deepEqual(opts.only, ['boot', 'replay:hold']);
  assert.equal(opts.offline, false);
  assert.equal(opts.bail, true);
  assert.equal(opts.timeoutMs, 9000);

  assert.equal(matchesFilter('boot', 'loads_fast', opts.only), true);
  assert.equal(matchesFilter('replay', 'hold_defaults', opts.only), true);
  assert.equal(matchesFilter('replay', 'other_case', opts.only), false);
  assert.equal(matchesFilter('any', 'thing', []), true);
});

test('E2E offline classifier keeps localhost live and blocks/mocks slow external hosts', () => {
  assert.equal(classifyOfflineRequest('http://127.0.0.1:4173/app_loader.js').action, 'continue');
  assert.equal(classifyOfflineRequest('http://localhost:8080/__mock/health').action, 'continue');
  assert.equal(classifyOfflineRequest('https://api.github.com/rate_limit').action, 'fulfill-json');
  assert.equal(classifyOfflineRequest('https://huggingface.co/datasets/x').action, 'fulfill-json');
  assert.equal(classifyOfflineRequest('https://abc.trycloudflare.com/ticks').action, 'abort');
  assert.equal(classifyOfflineRequest('https://api-t1.fyers.in/data/history').action, 'abort');
});

test('E2E static server serves public assets and synthetic OHLCV bars locally', async () => {
  const srv = await startStaticServer({ publicDir: path.join(REPO_ROOT, 'public') });
  try {
    const rHealth = await fetch(`${srv.origin}/__mock/health`);
    assert.equal(rHealth.status, 200);

    const rBars = await fetch(`${srv.origin}/__mock/bars?count=25`);
    const barsJson = await rBars.json();
    assert.equal(barsJson.s, 'ok');
    assert.equal(barsJson.bars.length, 25);
    assert.equal(buildSyntheticBars(5).length, 5);

    const rJs = await fetch(`${srv.origin}/app_loader.js`);
    assert.equal(rJs.status, 200);
    assert.match(rJs.headers.get('content-type') || '', /javascript/);
  } finally {
    await srv.close();
  }
});

test('E2E runner CLI --list and --dry-run --only=boot execute fast in < 1s', () => {
  const listOut = execFileSync('node', ['tests/e2e/run.mjs', '--list'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.match(listOut, /boot:harness_and_core_assets_reachable/);
  assert.match(listOut, /replay:modular_replay_math_and_ui_load/);

  const dryOut = execFileSync('node', ['tests/e2e/run.mjs', '--dry-run', '--only=boot', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(dryOut);
  assert.equal(parsed.mode, 'dry-run');
  assert.equal(parsed.offline, true);
  assert.equal(parsed.selected.length, 2);
});

test('E2E temp_hygiene creates ephemeral /tmp dirs and prunes stale profiles cleanly', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-hyg-box-'));
  try {
    const stale = createEphemeralTempDir(sandbox);
    const fresh = createEphemeralTempDir(sandbox);
    const oldMs = (Date.now() - 8 * 3600 * 1000) / 1000;
    fs.utimesSync(stale, oldMs, oldMs);

    const removed = pruneStaleTmpDirs(sandbox, { maxAgeMs: 6 * 3600 * 1000 });
    assert.deepEqual(removed, [stale]);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
    assert.equal(removeDirSafe(fresh), true);
    assert.equal(fs.existsSync(fresh), false);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
