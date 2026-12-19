/**
 * Shared local static HTTP server + synthetic OHLCV mock API + Playwright loader.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export function buildSyntheticBars(count = 120, stepSec = 60, endSec = 1765000000) {
  const bars = [];
  const start = endSec - count * stepSec;
  let price = 24500;
  for (let i = 0; i < count; i += 1) {
    const drift = ((i % 7) - 3) * 4.5;
    const open = Number(price.toFixed(2));
    const close = Number((price + drift).toFixed(2));
    const high = Number((Math.max(open, close) + 8.5).toFixed(2));
    const low = Number((Math.min(open, close) - 7.25).toFixed(2));
    bars.push({ time: (start + i * stepSec) * 1000, open, high, low, close, volume: 1000 + i * 15 });
    price = close;
  }
  return bars;
}

function buildStandaloneHarnessHtml() {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>tv-app offline harness</title></head>',
    '<body><div id="tv_chart_container"></div>',
    '<script>window.__tvTestHarness = true; window.__tvChartReadyCallbacks = [];',
    'window.TVOnChartReady = window.TVOnChartReady || function(cb){ if (typeof cb === "function") window.__tvChartReadyCallbacks.push(cb); };',
    '</script></body></html>',
  ].join('');
}

export async function startStaticServer({ publicDir, frontendDir = '', port = 0 } = {}) {
  const resolvedPublic = path.resolve(publicDir);
  const resolvedFrontend = frontendDir ? path.resolve(frontendDir) : '';

  const server = http.createServer((req, res) => {
    const rawUrl = (req.url || '/').split('?')[0];
    if (rawUrl === '/__mock/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (rawUrl === '/__mock/bars') {
      const u = new URL(req.url, 'http://127.0.0.1');
      const count = Math.min(2000, Math.max(10, Number(u.searchParams.get('count') || 120)));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ s: 'ok', bars: buildSyntheticBars(count) }));
      return;
    }
    if (rawUrl === '/harness.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildStandaloneHarnessHtml());
      return;
    }

    const rel = decodeURIComponent(rawUrl === '/' ? '/index.html' : rawUrl).replace(/^\/+/, '');
    const safeRel = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
    const candidates = [path.join(resolvedPublic, safeRel)];
    if (resolvedFrontend) candidates.push(path.join(resolvedFrontend, safeRel));

    const hit = candidates.find((p) => {
      const base = p.startsWith(resolvedPublic) ? resolvedPublic : resolvedFrontend;
      return base && p.startsWith(base) && fs.existsSync(p) && fs.statSync(p).isFile();
    });

    if (!hit) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(hit).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(hit).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const addr = server.address();
  return {
    server,
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    }),
  };
}

export async function resolvePlaywright({ repoRoot = '' } = {}) {
  const wsParent = repoRoot ? path.dirname(path.resolve(repoRoot)) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const toolsDir = path.join(wsParent, '.tools', 'playwright');
  const toolsBrowsers = path.join(toolsDir, 'browsers');
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(toolsBrowsers)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = toolsBrowsers;
  }
  const candidates = [
    process.env.PLAYWRIGHT_MODULE || '',
    path.join(toolsDir, 'node_modules/playwright/index.mjs'),
    '/tmp/pw-ci/node_modules/playwright/index.mjs',
    'playwright',
    'playwright-core',
  ].filter(Boolean);

  for (const mod of candidates) {
    try {
      const spec = (mod.startsWith('/') || mod.startsWith('.')) ? pathToFileURL(path.resolve(mod)).href : mod;
      const loaded = await import(spec);
      const pw = loaded.default || loaded;
      if (pw && pw.chromium) return pw;
    } catch {
      // try next candidate
    }
  }
  return null;
}
