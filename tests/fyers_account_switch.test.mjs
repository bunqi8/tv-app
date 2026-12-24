import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadFyersClient(initialUrl, isIndian = true) {
    const src = fs.readFileSync(path.resolve('public/fyers_api.js'), 'utf8');
    const sess = new Map();
    const ls = new Map();
    const urlObj = new URL(initialUrl);

    const accounts = [
        { id: 'acc_1', broker: 'fyers', fyId: 'FY11111', appId: 'APP1-100', displayName: 'User One', apiAccessToken: 'tok1' },
        { id: 'acc_2', broker: 'fyers', fyId: 'FY22222', appId: 'APP2-100', displayName: 'User Two', apiAccessToken: 'tok2' },
    ];
    ls.set('tv_broker_accounts', JSON.stringify(accounts));
    ls.set('tv_active_broker_id', 'acc_1');

    const sandbox = {
        console,
        URL,
        URLSearchParams,
        CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        localStorage: {
            getItem: (k) => (ls.has(k) ? ls.get(k) : null),
            setItem: (k, v) => ls.set(k, String(v)),
            removeItem: (k) => ls.delete(k),
        },
        sessionStorage: {
            getItem: (k) => (sess.has(k) ? sess.get(k) : null),
            setItem: (k, v) => sess.set(k, String(v)),
            removeItem: (k) => sess.delete(k),
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        indexedDB: { open: () => ({ onsuccess: null, onerror: null, onupgradeneeded: null }) },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        window: null,
        document: { addEventListener: () => {}, querySelector: () => null, getElementById: () => null },
    };
    const events = [];
    sandbox.window = {
        ...sandbox,
        location: {
            get href() { return urlObj.toString(); },
            get origin() { return urlObj.origin; },
            get pathname() { return urlObj.pathname; },
            get search() { return urlObj.search; },
        },
        history: {
            replaceState: (_s, _t, next) => {
                const n = new URL(next, urlObj.origin);
                urlObj.href = n.toString();
            },
        },
        addEventListener: () => {},
        dispatchEvent: (ev) => events.push(ev),
        __tvUpdateUrlParams: () => {
            // Mirror main.js _tvUpdateUrlParams() reading FyersAPI.getUrlAccountKey()
            const u = new URL(urlObj.origin + urlObj.pathname);
            const p = new URLSearchParams(urlObj.search);
            if (p.get('symbol')) u.searchParams.set('symbol', p.get('symbol'));
            if (isIndian) {
                const key = sandbox.window.FyersAPI.getUrlAccountKey();
                if (key) u.searchParams.set('account_id', key);
            } else if (p.get('account_id')) {
                u.searchParams.set('account_id', p.get('account_id'));
            }
            sandbox.window.history.replaceState({}, '', u.toString());
        },
    };
    sandbox.globalThis = sandbox.window;
    const ctx = vm.createContext(sandbox);
    // Stub initBrokerAccounts side effects by setting flag after eval? Eval full file cleanly.
    vm.runInContext(src, ctx, { filename: 'fyers_api.js' });
    return { api: sandbox.window.FyersAPI, sess, ls, urlObj, events };
}

test('FyersAPI.setActiveAccount updates URL and sessionStorage without reverting to stale ?account_id=', async () => {
    const { api, sess, ls, urlObj } = loadFyersClient('https://example.com/?symbol=NIFTY50-INDEX&account_id=FY11111', true);
    assert.equal(api.getActiveAccountId(), 'acc_1');

    const ok = await api.setActiveAccount('acc_2');
    assert.equal(ok, true);
    assert.equal(sess.get('tv_tab_active_fyers_account_id'), 'acc_2', 'sessionStorage must stay on new account');
    assert.equal(ls.get('tv_active_broker_id'), 'acc_2', 'localStorage default must update');
    assert.equal(api.getActiveAccountId(), 'acc_2', 'getActiveAccountId must not revert to old URL account');
    assert.equal(urlObj.searchParams.get('account_id'), 'FY22222', 'URL account_id must update to new account');
});

test('FyersAPI.setActiveAccount keeps MT5 URL ?account_id= untouched on non-Indian charts', async () => {
    const { api, sess, urlObj } = loadFyersClient('https://example.com/?symbol=DERIV:BTCUSD&account_id=9000000000001', false);
    const ok = await api.setActiveAccount('acc_2');
    assert.equal(ok, true);
    assert.equal(sess.get('tv_tab_active_fyers_account_id'), 'acc_2');
    assert.equal(api.getActiveAccountId(), 'acc_2');
    assert.equal(urlObj.searchParams.get('account_id'), '9000000000001', 'MT5 account_id in URL must remain untouched');
});

test('FyersAPI._getTabPinnedAccountId still honors fresh tab URL deep link', () => {
    const { api, sess } = loadFyersClient('https://example.com/?symbol=NIFTY50-INDEX&account_id=FY22222', true);
    assert.equal(api.getActiveAccountId(), 'acc_2');
    assert.equal(sess.get('tv_tab_active_fyers_account_id'), 'acc_2');
});

test('fyers_account_stream protects /orders from HTTP 429 clear429 races, bursts, and cross-tab spam', () => {
    const src = fs.readFileSync(path.resolve('public/features/fyers_account_stream.js'), 'utf8');
    assert.ok(src.includes('tv_fyers_rate_backoff_v1'), '429 backoff must persist cross-tab in localStorage');
    assert.ok(src.includes('endpointBackoffUntil[endpoint]'), 'per-endpoint 429 backoff must guard /orders');
    assert.ok(src.includes('if (reqStartedAt > 0 && (this.lastBackoffAt[cat] || 0) >= reqStartedAt) return;'), 'stale parallel 200 OK must never wipe a newer 429 backoff');
    assert.ok(src.includes('clear429(category, reqStartedAt, endpoint)'), '_apiGet must pass reqStartedAt into clear429');
    assert.ok(src.includes('if (had) this._saveBackoff();'), 'clear429 must clear persisted backoff only when one was active');
    assert.ok(src.includes('for (const fn of [() => this.fetchFunds(), () => this.fetchPositions(), () => this.fetchOrders()])'), 'wave1 must stagger calls instead of simultaneous burst');
    assert.ok(src.includes('tv_fyers_hist_sync_at_v1') && src.includes('tv_fyers_snap_at_v1'), 'cross-tab sync timestamps must prevent duplicate tab bursts');
    assert.ok(src.includes('TVWsLeaderBus.attachFyers') && src.includes('!this._wsFollowing'), 'multi-tab FYERS WS must use single-leader BroadcastChannel bus with zero follower REST polling');
});

test('FyersAPI.checkAndAutoRenewTokens renews expired non-active accounts sequentially with active first', async () => {
    const { api } = loadFyersClient('https://example.com/?symbol=NIFTY50-INDEX', true);
    const nowSec = Math.floor(Date.now() / 1000);
    const calls = [];
    const accounts = [
        { id: 'acc_2', fyId: 'FY22222', webuiRefreshToken: 'rt2', pin: '1234', apiAccessToken: 'a2', apiExpiresAt: nowSec - 3600, webuiAccessToken: 'w2', webuiExpiresAt: nowSec - 1800 },
        { id: 'acc_3', fyId: 'FY33333', webuiRefreshToken: 'rt3', pin: '', apiAccessToken: 'a3', apiExpiresAt: nowSec - 3600 },
        { id: 'acc_1', fyId: 'FY11111', webuiRefreshToken: 'rt1', pin: '5678', apiAccessToken: 'a1', apiExpiresAt: nowSec + 120, webuiAccessToken: 'w1', webuiExpiresAt: nowSec + 3600 },
    ];
    api.getEngineConfig = () => ({ autoRefresh: true, leadTimeMinutes: 10, githubPat: 'tok' });
    api.hasCachedPrivateEngine = () => true;
    api.getAccounts = () => accounts;
    api.getActiveAccountId = () => 'acc_1';
    api.isRefreshExpired = () => false;
    api._getAutoRenewGuard = () => ({});
    api.refreshAccountToken = async (id, isManual, _pin, opts) => { calls.push({ id, isManual, forceWebui: Boolean(opts?.forceWebui) }); return { success: true }; };
    await api.checkAndAutoRenewTokens();
    assert.deepEqual(calls, [
        { id: 'acc_1', isManual: false, forceWebui: false },
        { id: 'acc_2', isManual: false, forceWebui: true },
    ]);
    const streamSrc = fs.readFileSync(path.resolve('public/features/fyers_account_stream.js'), 'utf8');
    assert.ok(streamSrc.includes("ev === 'fyers_token_refreshed' && e?.detail?.account?.id"), 'non-active token refresh must not force-reconnect active WS');
});
