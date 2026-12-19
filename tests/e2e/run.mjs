#!/usr/bin/env node
/**
 * Fast, modular Playwright/CDP E2E runner for tv-app / tv_frontend.
 *
 * Examples:
 *   node tests/e2e/run.mjs --list
 *   node tests/e2e/run.mjs --only=replay
 *   node tests/e2e/run.mjs --only=replay:modular_replay_math_and_ui_load --bail
 *   node tests/e2e/run.mjs --dry-run --only=boot
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs, matchesFilter } from './lib/cli.mjs';
import { startStaticServer, resolvePlaywright } from './lib/server.mjs';
import { attachOfflineRoutes } from './lib/offline_mocks.mjs';
import { createEphemeralTempDir, removeDirSafe, pruneStaleTmpDirs } from './lib/temp_hygiene.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const SPECS_DIR = path.join(__dirname, 'specs');

async function loadSpecs() {
  if (!fs.existsSync(SPECS_DIR)) return [];
  const files = fs.readdirSync(SPECS_DIR).filter((f) => f.endsWith('.spec.mjs')).sort();
  const list = [];
  for (const fn of files) {
    const mod = await import(pathToFileURL(path.join(SPECS_DIR, fn)).href);
    const suite = mod.suite || fn.replace(/\.spec\.mjs$/, '');
    for (const c of mod.cases || []) {
      list.push({ suite, name: c.name, run: c.run, file: fn });
    }
  }
  return list;
}

async function main() {
  pruneStaleTmpDirs(os.tmpdir());
  const opts = parseArgs(process.argv.slice(2));
  const allCases = await loadSpecs();
  const selected = allCases.filter((c) => matchesFilter(c.suite, c.name, opts.only));

  if (opts.list) {
    for (const c of selected) {
      console.log(`${c.suite}:${c.name} (${c.file})`);
    }
    console.log(`Total: ${selected.length}/${allCases.length} cases`);
    return;
  }

  if (selected.length === 0) {
    console.error(`No E2E cases matched --only=${opts.only.join(',') || '(none)'}`);
    process.exitCode = 1;
    return;
  }

  const publicDir = opts.publicDir || path.join(REPO_ROOT, 'public');
  const siblingFrontend = path.join(path.dirname(REPO_ROOT), 'tv_frontend', 'public');
  const frontendDir = opts.frontendDir || (fs.existsSync(siblingFrontend) ? siblingFrontend : '');

  const srv = await startStaticServer({ publicDir, frontendDir, port: opts.port });

  if (opts.dryRun) {
    try {
      const res = await fetch(`${srv.origin}/__mock/health`);
      if (!res.ok) throw new Error(`Mock health check failed: ${res.status}`);
      const out = {
        mode: 'dry-run',
        offline: opts.offline,
        origin: srv.origin,
        selected: selected.map((c) => `${c.suite}:${c.name}`),
      };
      console.log(opts.json ? JSON.stringify(out) : `E2E_DRY_RUN_OK (${selected.length} cases ready, offline=${opts.offline})`);
    } finally {
      await srv.close();
    }
    return;
  }

  let browser = null;
  let ownsBrowser = false;
  let tempProfileDir = '';
  const results = [];
  const cleanupTemp = () => {
    if (tempProfileDir) {
      removeDirSafe(tempProfileDir);
      tempProfileDir = '';
    }
  };
  const onSig = () => {
    cleanupTemp();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    const pw = await resolvePlaywright({ repoRoot: REPO_ROOT });
    if (!pw) {
      console.error(
        'Playwright not found. Install locally in /tmp/pw-ci (matches CI) or set PLAYWRIGHT_MODULE / CDP_URL:\n' +
        '  npm install --prefix /tmp/pw-ci --no-save playwright && /tmp/pw-ci/node_modules/.bin/playwright install chromium'
      );
      process.exitCode = 2;
      return;
    }

    let context = null;
    if (opts.cdpUrl) {
      browser = await pw.chromium.connectOverCDP(opts.cdpUrl);
      context = await browser.newContext();
    } else {
      tempProfileDir = createEphemeralTempDir();
      browser = await pw.chromium.launch({ headless: !opts.headful });
      ownsBrowser = true;
      context = await browser.newContext();
    }
    if (opts.offline) {
      await attachOfflineRoutes(context);
    }

    for (const tc of selected) {
      const t0 = Date.now();
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
      page.setDefaultTimeout(opts.timeoutMs);

      try {
        await tc.run({ page, context, origin: srv.origin, offline: opts.offline });
        if (pageErrors.length > 0) {
          throw new Error(`Uncaught pageerror: ${pageErrors.join(' | ')}`);
        }
        const ms = Date.now() - t0;
        results.push({ id: `${tc.suite}:${tc.name}`, ok: true, ms });
        if (!opts.json) console.log(`✔ ${tc.suite}:${tc.name} (${ms}ms)`);
      } catch (err) {
        const ms = Date.now() - t0;
        results.push({ id: `${tc.suite}:${tc.name}`, ok: false, ms, error: err.message });
        console.error(`✘ ${tc.suite}:${tc.name} (${ms}ms): ${err.stack || err.message}`);
        process.exitCode = 1;
        if (opts.bail) break;
      } finally {
        await page.close().catch(() => {});
      }
    }

    await context.close().catch(() => {});
    if (opts.json) {
      console.log(JSON.stringify({ offline: opts.offline, results }));
    }
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    if (browser && ownsBrowser) await browser.close().catch(() => {});
    cleanupTemp();
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
