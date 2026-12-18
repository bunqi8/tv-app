import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadSandbox(extra = {}) {
    const store = new Map();
    const ls = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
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
        setTimeout,
        clearTimeout,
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
