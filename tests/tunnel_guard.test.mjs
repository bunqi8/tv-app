import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadSandbox(extra = {}) {
    const store = new Map();
    const timers = new Set();
    const ls = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
    };
    const trackedSetTimeout = (fn, ms, ...args) => {
        const id = setTimeout(() => { timers.delete(id); fn(...args); }, ms);
        id.unref?.();
        timers.add(id);
        return id;
    };
    const sb = {
        window: {},
        localStorage: ls,
        sessionStorage: ls,
        document: { addEventListener: () => {}, visibilityState: 'visible', hidden: false },
        navigator: { onLine: true },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: trackedSetTimeout,
        clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
        setInterval: () => 0,
        clearInterval: () => {},
        URL,
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        ...extra,
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/mt5_tunnel_guard.js'), 'utf8'), sb);
    return sb;
}

test('TVMt5TunnelGuard validates migration URLs strictly against SSRF, downgrade, and hijack', () => {
    const sb = loadSandbox({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ Status: 0 }) }) });
    const g = sb.window.TVMt5TunnelGuard;
    const cur = 'https://your-old-bridge.trycloudflare.com/gw_2026-DEC-18_old';

    // Valid Quick Tunnel rotation & same-origin shield token rotation
    assert.equal(
        g.validateMigrationUrl('https://your-new-bridge.trycloudflare.com/gw_2026-DEC-18_new/', cur),
        'https://your-new-bridge.trycloudflare.com/gw_2026-DEC-18_new'
    );
    assert.equal(
        g.validateMigrationUrl('https://custom.bridge.example.invalid/gw_2', 'https://custom.bridge.example.invalid/gw_1'),
        'https://custom.bridge.example.invalid/gw_2'
    );

    // Rejected attacks / downgrades
    assert.equal(g.validateMigrationUrl('http://your-new-bridge.trycloudflare.com', cur), null);
    assert.equal(g.validateMigrationUrl('http://127.0.0.1:8000', cur), null);
    assert.equal(g.validateMigrationUrl('https://127.0.0.1:8000/latest', cur), null);
    assert.equal(g.validateMigrationUrl('https://attacker.example.com/steal', cur), null);
    assert.equal(g.validateMigrationUrl('https://user:pass@your-new-bridge.trycloudflare.com', cur), null);
    assert.equal(g.validateMigrationUrl('https://your-new-bridge.trycloudflare.com/../etc', cur), null);
    assert.equal(g.validateMigrationUrl('https://your-new-bridge.trycloudflare.com?q=1', cur), null);
    assert.equal(g.validateMigrationUrl('javascript:alert(1)', cur), null);
});

test('TVMt5TunnelGuard DoH pre-check skips non-Quick-Tunnel URLs, suppresses NXDOMAIN, and fails open offline', async () => {
    const dohUrls = [];
    let dohBehavior = 'nxdomain';
    const sb = loadSandbox({
        fetch: async (url) => {
            dohUrls.push(String(url));
            if (dohBehavior === 'throw') throw new Error('network blocked');
            return {
                ok: true,
                status: 200,
                json: async () => (dohBehavior === 'nxdomain' ? { Status: 3 } : { Status: 0, Answer: [{ data: '198.51.100.1' }] }),
            };
        },
    });
    const g = sb.window.TVMt5TunnelGuard;

    // LAN / custom host must never hit external DoH
    const lanRes = await g.checkQuickTunnelDns('https://127.0.0.1:8000');
    assert.equal(lanRes.ok, true);
    assert.equal(lanRes.reason, 'not_quick_tunnel');
    assert.equal(dohUrls.length, 0);

    // Quick Tunnel NXDOMAIN suppressed & cached
    const nxd = await g.checkQuickTunnelDns('https://your-dead-bridge.trycloudflare.com/gw_1');
    assert.equal(nxd.ok, false);
    assert.equal(nxd.nxdomain, true);
    assert.equal(dohUrls.length, 1);

    // Cached NXDOMAIN avoids duplicate DoH fetch
    const nxd2 = await g.checkQuickTunnelDns('https://your-dead-bridge.trycloudflare.com/gw_1');
    assert.equal(nxd2.nxdomain, true);
    assert.equal(dohUrls.length, 1);

    // DoH offline / blocked must fail open cleanly
    g.invalidateDnsCache('https://your-dead-bridge.trycloudflare.com');
    dohBehavior = 'throw';
    const offlineRes = await g.checkQuickTunnelDns('https://your-dead-bridge.trycloudflare.com');
    assert.equal(offlineRes.ok, true);
    assert.equal(offlineRes.inconclusive, true);
});

test('MT5Client uses DoH NXDOMAIN skip + Gist auto-recovery and make-before-break tunnel_migration', async () => {
    const sockets = [];
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.readyState = FakeWebSocket.CONNECTING;
            this.closed = false;
            sockets.push(this);
        }
        send() {}
        close() {
            this.closed = true;
            this.readyState = FakeWebSocket.CLOSED;
        }
    }
    FakeWebSocket.CONNECTING = 0;
    FakeWebSocket.OPEN = 1;
    FakeWebSocket.CLOSING = 2;
    FakeWebSocket.CLOSED = 3;

    const netCalls = [];
    const sb = loadSandbox({
        WebSocket: FakeWebSocket,
        fetch: async (url) => {
            const u = String(url);
            netCalls.push(u);
            if (u.startsWith('https://cloudflare-dns.com/')) {
                return { ok: true, status: 200, json: async () => ({ Status: 3 }) };
            }
            if (u.includes('your-old-bridge.trycloudflare.com')) {
                throw new Error('Should never probe NXDOMAIN quick tunnel');
            }
            return { ok: true, status: 200, json: async () => ({ accounts: [{ id: 'acc1', login: 202905108, is_connected: true }] }) };
        },
    });
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const api = sb.window.MT5API;
    await api._bootGistGatePromise?.catch?.(() => {});
    await api._activeSyncPromise?.catch?.(() => {});

    const ep = {
        id: 'ep1',
        name: 'oracle',
        url: 'https://your-old-bridge.trycloudflare.com',
        enabled: true,
        status: 'offline',
        apiKey: 'k1234',
        gistId: 'gist_demo',
    };
    api.endpoints = [ep];
    api.activeEndpointId = 'ep1';
    api._bootGistGateSettled = true;
    api._secretsDecrypted = true;
    api.syncEndpointFromGist = async () => ({ success: false, changed: false });

    // NXDOMAIN from DoH skips direct fetch completely (0 calls to dead quick tunnel)
    netCalls.length = 0;
    await api.syncAccounts(false);
    assert.equal(netCalls.some(u => u.startsWith('https://your-old-bridge.trycloudflare.com')), false);
    assert.equal(netCalls.some(u => u.startsWith('https://cloudflare-dns.com/')), true);

    // Bring up initial socket on new URL and test make-before-break tunnel_migration
    ep.url = 'https://your-live-bridge.trycloudflare.com/gw_1';
    ep.status = 'online';
    ep._nextRetryAt = 0;
    api._openEndpointWebSocket(ep, { force: true });
    const oldSock = sockets[sockets.length - 1];
    oldSock.readyState = FakeWebSocket.OPEN;
    oldSock.onopen();

    // Register an in-flight pending WS RPC on ep1
    let rpcRejected = false;
    api._wsPendingRequests.set('req_1', { epId: 'ep1', reject: () => { rpcRejected = true; }, timer: setTimeout(() => {}, 5000) });

    // Reject malicious attacker tunnel_migration
    oldSock.onmessage({ data: JSON.stringify({ type: 'tunnel_migration', new_url: 'https://attacker.example.com/steal' }) });
    assert.equal(ep.url, 'https://your-live-bridge.trycloudflare.com/gw_1');

    // Accept legitimate Quick Tunnel migration WITHOUT closing oldSock or rejecting req_1 before newSock opens
    oldSock.onmessage({ data: JSON.stringify({ type: 'tunnel_migration', new_url: 'https://your-new-bridge.trycloudflare.com/gw_2' }) });
    assert.equal(ep.url, 'https://your-new-bridge.trycloudflare.com/gw_2');
    assert.equal(rpcRejected, false);
    assert.equal(oldSock.closed, false);

    const newSock = sockets[sockets.length - 1];
    assert.ok(newSock.url.startsWith('wss://your-new-bridge.trycloudflare.com/'));
    assert.equal(api.wsSockets.get('ep1'), oldSock); // still serves live traffic while newSock connects

    newSock.readyState = FakeWebSocket.OPEN;
    newSock.onopen();
    assert.equal(api.wsSockets.get('ep1'), newSock);
    assert.equal(rpcRejected, false);

    clearTimeout(api._wsPendingRequests.get('req_1').timer);
    api._wsPendingRequests.clear();
});

test('TVMt5TunnelGuard resource gating, fast Gist recovery, and DoH-first Ping prevent offline error floods', async () => {
    const netUrls = [];
    let dohStatus = 3;
    let gistUrl = 'https://your-dead-bridge.trycloudflare.com/gw_1';

    const sb = loadSandbox({
        fetch: async (url) => {
            const u = String(url);
            netUrls.push(u);
            if (u.startsWith('https://cloudflare-dns.com/')) {
                return { ok: true, status: 200, json: async () => (dohStatus === 3 ? { Status: 3 } : { Status: 0, Answer: [{ data: '198.51.100.1' }] }) };
            }
            return { ok: true, status: 200, json: async () => ({ status: 'online', accounts: [{ id: 'acc1', login: 202905108, is_connected: true }] }) };
        },
    });
    const g = sb.window.TVMt5TunnelGuard;
    const ep = { id: 'ep1', url: 'https://your-dead-bridge.trycloudflare.com/gw_1', enabled: true, status: 'offline', gistId: 'g1' };
    let ensureWsCalls = 0;
    let syncAccForced = 0;
    const mockApi = {
        endpoints: [ep],
        accounts: [
            { id: 'acc1', endpointId: 'ep1', is_connected: true },
            { id: 'acc_off', endpointId: 'ep1', is_connected: false },
            { id: 'acc_paused', endpointId: 'ep1', is_connected: true },
        ],
        wsSockets: new Map(),
        isAccountPaused: (id) => id === 'acc_paused',
        _isPlaceholderEndpointUrl: () => false,
        _resetEndpointBackoff: (e) => { e._nextRetryAt = 0; e._failCount = 0; },
        _noteEndpointFailure: (e, err) => { e.status = 'offline'; e.error = err; e._nextRetryAt = Date.now() + 30000; },
        _canProbeEndpoint: () => true,
        saveConfig: () => {},
        notifyAccountListeners: () => {},
        ensureWebSocket: () => { ensureWsCalls++; },
        syncEndpointFromGist: async () => {
            const changed = ep.url !== gistUrl;
            ep.url = gistUrl;
            return { success: true, changed, url: gistUrl };
        },
        syncAccounts: async (force) => {
            if (force) syncAccForced++;
            ep.status = 'online';
            ep._offlineReason = null;
        },
    };

    // Offline endpoint blocks non-sync resource calls cleanly
    assert.equal(g.canFetchEndpointResource(mockApi, ep, 'acc1'), false);

    // Online endpoint blocks paused or disconnected accounts while allowing healthy connected account
    ep.status = 'online';
    assert.equal(g.canFetchEndpointResource(mockApi, ep, 'acc1'), true);
    assert.equal(g.canFetchEndpointResource(mockApi, ep, 'acc_off'), false);
    assert.equal(g.canFetchEndpointResource(mockApi, ep, 'acc_paused'), false);
    ep.status = 'offline';

    // Manual Ping when DNS is NXDOMAIN must NOT hit dead endpoint HTTP /health
    netUrls.length = 0;
    const pingDead = await g.testSingleEndpointSmart(mockApi, 'ep1', false, {});
    assert.equal(pingDead.success, false);
    assert.equal(pingDead.nxdomain, true);
    assert.equal(ep._offlineReason, 'tunnel_dns_nxdomain');
    assert.equal(netUrls.some(u => u.includes('/health')), false);

    // When Gist delivers a live healthy URL, fastRecoverEndpoints wakes immediately without dead-URL fetches
    gistUrl = 'https://your-healthy-bridge.trycloudflare.com/gw_2';
    dohStatus = 0;
    netUrls.length = 0;
    const rec = await g.fastRecoverEndpoints(mockApi, { manual: false });
    assert.equal(rec.recovered, 1);
    assert.equal(syncAccForced, 1);
    assert.equal(ensureWsCalls, 1);
    assert.equal(ep.status, 'online');
    assert.equal(ep._offlineReason, null);
});

test('classifyBridgeError auto-heals cloaked HTTP 404 via Gist without screaming error toast', async () => {
    const toasts = [];
    const sb = loadSandbox({});
    const g = sb.window.TVMt5TunnelGuard;
    sb.window.TVNotify = { show: (t) => toasts.push(t) };
    const ep = { id: 'ep1', name: 'oracle_cloud', url: 'https://your-live-bridge.trycloudflare.com/gw_2026-DEC-19_old', gistId: 'g1', apiKey: 'k1' };
    let syncCalls = 0;
    sb.window.MT5API = {
        syncEndpointFromGist: async () => {
            syncCalls++;
            ep.url = 'https://your-live-bridge.trycloudflare.com/gw_2026-DEC-21_new';
            return { success: true, changed: true, url: ep.url };
        }
    };
    const ci = g.classifyBridgeError(ep, 'HTTP 404', 'http');
    assert.equal(ci.reason, 'shield_rejected');
    assert.equal(ci.autoHealing, true);
    assert.equal(ci.stopPolling, false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(syncCalls, 1);
    assert.equal(ep._offlineReason, '');
    assert.ok(toasts.some((t) => t.type === 'info' && /auto-healed/i.test(t.message)));
    assert.equal(toasts.some((t) => t.type === 'error'), false, 'must NOT show CRITICAL error toast when Gist auto-heal succeeds');
});
