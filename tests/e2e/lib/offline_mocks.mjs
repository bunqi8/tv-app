/**
 * Fast `--offline` network isolation & mock API helper for headless E2E runs.
 * Prevents dead cloudflared tunnels, GitHub API limits, HF fetches, or live broker hosts
 * from turning a 10s targeted test into a 3-minute timeout hang.
 */

const DEFAULT_OFFLINE_BLOCK_HOSTS = [
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'gist.github.com',
  'api.huggingface.co',
  'huggingface.co',
  'cdn-lfs.hf.co',
  'trycloudflare.com',
  'api-t1.fyers.in',
  'api.fyers.in',
  'telemetry.tradingview.com',
];

export function isLocalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  } catch {
    return /^(data:|blob:|about:|file:)/i.test(String(rawUrl || ''));
  }
}

export function classifyOfflineRequest(rawUrl, blockHosts = DEFAULT_OFFLINE_BLOCK_HOSTS) {
  const s = String(rawUrl || '');
  if (!s || isLocalUrl(s)) return { action: 'continue', reason: 'local' };
  let host = '';
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch {
    return { action: 'continue', reason: 'non-http' };
  }
  const matched = blockHosts.some((h) => host === h || host.endsWith('.' + h));
  if (matched) {
    if (s.includes('api.github.com') || s.includes('huggingface.co')) {
      return { action: 'fulfill-json', status: 200, body: { offlineMock: true, items: [] }, reason: host };
    }
    return { action: 'abort', reason: host };
  }
  return { action: 'abort', reason: `external:${host}` };
}

export async function attachOfflineRoutes(context, options = {}) {
  const blockHosts = options.blockHosts || DEFAULT_OFFLINE_BLOCK_HOSTS;
  const blockedLog = [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    const verdict = classifyOfflineRequest(url, blockHosts);
    if (verdict.action === 'continue') {
      return route.continue();
    }
    blockedLog.push({ url, action: verdict.action, reason: verdict.reason });
    if (verdict.action === 'fulfill-json') {
      return route.fulfill({
        status: verdict.status || 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(verdict.body || {}),
      });
    }
    return route.abort('failed');
  });
  return { blockedLog };
}
