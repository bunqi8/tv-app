/**
 * Hardened FYERS WebUI CORS Relay (Cloudflare Worker — Free Tier)
 * Zero secrets stored, zero logs, strict Origin + 3-endpoint allowlist.
 */
const UPSTREAM_BASE = 'https://api-t1.fyers.in';
const FYERS_ORIGIN = 'https://trade.fyers.in';
const MAX_QUERY_LEN = 4096;

const ALLOWED_EXACT = new Set([
  'https://bunqi8.github.io',
  'https://bunqi8-tv-app.hf.space',
  'https://bunqi8-tv-frontend.hf.space'
]);

const ALLOWED_PATTERNS = [
  /^https:\/\/bunqi8-tv-app(?:-[a-z0-9-]+)?\.static\.hf\.space$/,
  /^https:\/\/bunqi8-tv-frontend(?:-[a-z0-9-]+)?\.static\.hf\.space$/,
  /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/
];

const ROUTES = {
  '/indus/history': {
    upstream: '/indus/history',
    params: new Set(['symbol', 'resolution', 'from', 'to', 'token_id', 'dataReq', 'contFlag', 'countback', 'currencyCode']),
    required: ['symbol', 'resolution', 'from', 'to', 'token_id'],
    requireAuth: false
  },
  '/history': {
    upstream: '/indus/history',
    params: new Set(['symbol', 'resolution', 'from', 'to', 'token_id', 'dataReq', 'contFlag', 'countback', 'currencyCode']),
    required: ['symbol', 'resolution', 'from', 'to', 'token_id'],
    requireAuth: false
  },
  '/indus/data/v1/multiSymbols': {
    upstream: '/indus/data/v1/multiSymbols',
    params: new Set(['symbol']),
    required: ['symbol'],
    requireAuth: true
  },
  '/multiSymbols': {
    upstream: '/indus/data/v1/multiSymbols',
    params: new Set(['symbol']),
    required: ['symbol'],
    requireAuth: true
  },
  '/gk/verify_token': {
    upstream: '/gk/verify_token',
    params: new Set(),
    required: [],
    requireAuth: true
  },
  '/verify_token': {
    upstream: '/gk/verify_token',
    params: new Set(),
    required: [],
    requireAuth: true
  }
};

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  const o = origin.trim();
  return ALLOWED_EXACT.has(o) || ALLOWED_PATTERNS.some((re) => re.test(o));
}

function isLikelyJwt(val) {
  if (!val || typeof val !== 'string') return false;
  const s = val.trim();
  return s.length >= 20 && s.length <= 4096 && (s.split('.').length - 1) >= 2 && !/[\r\n\s]/.test(s);
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Relay-Key',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
}

function jsonResp(obj, status, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders }
  });
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return jsonResp({ status: 'ok', relay: 'fyers-cors-worker', version: '1.0.0' }, 200);
    }

    const spec = ROUTES[url.pathname];
    if (!spec) return jsonResp({ s: 'error', message: 'not_found' }, 404);

    const origin = (request.headers.get('Origin') || '').trim();
    if (!isAllowedOrigin(origin)) return jsonResp({ s: 'error', message: 'origin_forbidden' }, 403);

    const cHeaders = corsHeaders(origin);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cHeaders });
    if (request.method !== 'GET') return jsonResp({ s: 'error', message: 'method_not_allowed' }, 405, cHeaders);

    if (env && env.RELAY_SHARED_KEY) {
      const got = (request.headers.get('X-Relay-Key') || '').trim();
      if (got !== String(env.RELAY_SHARED_KEY).trim()) {
        return jsonResp({ s: 'error', message: 'unauthorized_relay' }, 401, cHeaders);
      }
    }

    if (url.search.length > MAX_QUERY_LEN) return jsonResp({ s: 'error', message: 'query_too_large' }, 400, cHeaders);

    const filtered = new URLSearchParams();
    const present = new Set();
    for (const [k, v] of url.searchParams.entries()) {
      if (!spec.params.has(k)) continue;
      if (v.length > 1024 || /[\r\n\0]/.test(v)) return jsonResp({ s: 'error', message: 'invalid_params' }, 400, cHeaders);
      filtered.append(k, v);
      if (v.trim()) present.add(k);
    }
    for (const req of spec.required) {
      if (!present.has(req)) return jsonResp({ s: 'error', message: 'invalid_params' }, 400, cHeaders);
    }

    const upHeaders = {
      'Origin': FYERS_ORIGIN,
      'Referer': `${FYERS_ORIGIN}/`,
      'Accept': 'application/json, text/plain, */*',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
    };
    if (spec.requireAuth) {
      const auth = (request.headers.get('Authorization') || '').trim();
      if (!isLikelyJwt(auth)) return jsonResp({ s: 'error', message: 'invalid_jwt_authorization' }, 401, cHeaders);
      upHeaders.Authorization = auth;
    }

    const qs = filtered.toString();
    const target = `${UPSTREAM_BASE}${spec.upstream}${qs ? `?${qs}` : ''}`;
    try {
      const up = await fetch(target, { method: 'GET', headers: upHeaders, redirect: 'manual' });
      const out = new Headers(cHeaders);
      out.set('Content-Type', up.headers.get('content-type') || 'application/json; charset=utf-8');
      return new Response(up.body, { status: up.status, headers: out });
    } catch (_) {
      return jsonResp({ s: 'error', message: 'upstream_unreachable' }, 502, cHeaders);
    }
  }
};
