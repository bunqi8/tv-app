import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function createMockEnv() {
    const held = new Map(); // lockName -> { owner, queue: [] }
    const channels = new Map(); // name -> Set<MockBC>

    const locks = {
        request(name, optOrCb, maybeCb) {
            const opts = typeof optOrCb === 'function' ? {} : (optOrCb || {});
            const cb = typeof optOrCb === 'function' ? optOrCb : maybeCb;
            let entry = held.get(name);
            if (!entry) { entry = { busy: false, queue: [] }; held.set(name, entry); }

            const run = () => {
                entry.busy = true;
                let res;
                try { res = cb({ name }); } catch (e) { entry.busy = false; return Promise.reject(e); }
                return Promise.resolve(res).finally(() => {
                    entry.busy = false;
                    while (entry.queue.length) {
                        const next = entry.queue.shift();
                        if (next.aborted) continue;
                        next.start();
                        break;
                    }
                });
            };

            if (!entry.busy) return run();
            if (opts.ifAvailable) return Promise.resolve(cb(null));
            return new Promise((resolve, reject) => {
                const waiter = {
                    aborted: false,
                    start: () => run().then(resolve, reject)
                };
                if (opts.signal) {
                    if (opts.signal.aborted) { waiter.aborted = true; reject(new Error('AbortError')); return; }
                    opts.signal.addEventListener('abort', () => { waiter.aborted = true; reject(new Error('AbortError')); }, { once: true });
                }
                entry.queue.push(waiter);
            });
        }
    };

    class MockBroadcastChannel {
        constructor(name) {
            this.name = name;
            this.onmessage = null;
            this.closed = false;
            if (!channels.has(name)) channels.set(name, new Set());
            channels.get(name).add(this);
        }
        postMessage(data) {
            if (this.closed) return;
            const set = channels.get(this.name);
            if (!set) return;
            for (const peer of set) {
                if (peer === this || peer.closed) continue;
                if (typeof peer.onmessage === 'function') peer.onmessage({ data: structuredClone(data) });
            }
        }
        close() {
            this.closed = true;
            const set = channels.get(this.name);
            if (set) set.delete(this);
        }
    }

    return { locks, BroadcastChannel: MockBroadcastChannel };
}

function loadBus(env) {
    const ctx = {
        console, Date, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Promise,
        AbortController, setTimeout, clearTimeout, structuredClone,
        navigator: { locks: env.locks },
        BroadcastChannel: env.BroadcastChannel,
        addEventListener: () => {}
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const src = fs.readFileSync(new URL('../public/features/ws_leader_bus.js', import.meta.url), 'utf8');
    vm.runInContext(src, ctx, { filename: 'ws_leader_bus.js' });
    return { api: ctx.TVWsLeaderBus, src };
}

function makeFakeEngine() {
    const emitted = [];
    let wsOpens = 0;
    let restCalls = 0;
    let histCalls = 0;
    const engine = {
        orderWsConnected: false,
        orderWsConnecting: false,
        _wsFollowing: false,
        _leaderWsConnected: false,
        _leaderWsConnecting: false,
        _wsStandby: false,
        _eagerHistoryTimer: null,
        state: {
            dataSource: 'none', funds: null, positions: [], positionsOverall: {},
            orders: [], allOrders: [], trades: [], holdings: [], holdingsOverall: {},
            profile: null, lastUpdatedMs: 0, lastRestSyncMs: 0, lastWsMessageMs: 0, lastError: ''
        },
        emitted,
        get counts() { return { wsOpens, restCalls, histCalls }; },
        hasApiAccessToken: () => true,
        connectOrderWebSocket() { wsOpens += 1; this.orderWsConnected = true; this.state.dataSource = 'ws'; this._emit('fyers_order_ws_status', { connected: true, dataSource: 'ws' }); },
        disconnectOrderWebSocket() { this.orderWsConnected = false; },
        refreshAccountSnapshot() { restCalls += 1; this.state.lastRestSyncMs = Date.now(); this.state.funds = { totalBalance: 987.11 }; this._emit('fyers_funds_updated', { funds: this.state.funds }); return Promise.resolve({ success: true }); },
        syncAllHistoricalReports() { histCalls += 1; return Promise.resolve({ success: true }); },
        _syncRestFallbackState() {},
        _stopRestFallback() {},
        _emit(name, detail) { emitted.push({ name, detail }); },
        getReadOnlySnapshot() {
            return {
                orderWsConnected: Boolean(this.orderWsConnected || (this._wsFollowing && this._leaderWsConnected)),
                orderWsViaLeader: Boolean(this._wsFollowing && this._leaderWsConnected),
                funds: this.state.funds,
                orders: this.state.orders,
                positions: this.state.positions
            };
        }
    };
    return engine;
}

const flush = () => new Promise((r) => setTimeout(r, 25));

test('ws_leader_bus elects 1 leader per account, fans out realtime deltas, fails over on close, and uses zero localStorage', async () => {
    const env = createMockEnv();
    const { api, src } = loadBus(env);
    assert.ok(!/localStorage\.setItem/.test(src), 'ws_leader_bus must never write localStorage (Tag 14 IPC guard)');

    const tab1 = makeFakeEngine();
    const tab2 = makeFakeEngine();
    const tabOtherAcc = makeFakeEngine();

    api.attachFyers(tab1, { id: 'fy_A' }, true, {}, env);
    await flush();
    api.attachFyers(tab2, { id: 'fy_A' }, true, {}, env);
    await flush();
    api.attachFyers(tabOtherAcc, { id: 'fy_B' }, true, {}, env);
    await flush();

    // Exactly 1 WS and 1 REST snapshot on fy_A; tab2 is a live follower with 0 WS & 0 REST
    assert.equal(tab1.counts.wsOpens, 1);
    assert.equal(tab1.counts.restCalls, 1);
    assert.equal(tab2.counts.wsOpens, 0);
    assert.equal(tab2.counts.restCalls, 0);
    assert.equal(tab2._wsFollowing, true);
    assert.equal(tab2.getReadOnlySnapshot().orderWsConnected, true);
    assert.equal(tab2.getReadOnlySnapshot().orderWsViaLeader, true);
    assert.equal(tab2.state.funds.totalBalance, 987.11);

    // Different account (fy_B) gets its own independent single leader
    assert.equal(tabOtherAcc.counts.wsOpens, 1);
    assert.equal(tabOtherAcc._wsFollowing, false);

    // Live order delta on Leader immediately appears on Follower (and never leaks to fy_B)
    tab1.state.orders = [{ id: 'ord_1', status: 'WORKING' }];
    tab1.state.allOrders = tab1.state.orders;
    tab1._emit('fyers_orders_updated', { orders: tab1.state.orders });
    assert.equal(tab2.state.orders.length, 1);
    assert.equal(tab2.state.orders[0].id, 'ord_1');
    assert.equal(tabOtherAcc.state.orders.length, 0);
    assert.ok(tab2.emitted.some((e) => e.name === 'fyers_orders_updated' && e.detail.viaLeader));

    // Close Leader tab -> Follower automatically promotes and opens the single WS
    api.releaseFyers(tab1);
    await flush();
    assert.equal(tab2._wsFollowing, false);
    assert.equal(tab2.counts.wsOpens, 1);
    assert.equal(tab2.orderWsConnected, true);

    api.releaseFyers(tab2);
    api.releaseFyers(tabOtherAcc);
    if (tab1._eagerHistoryTimer) clearTimeout(tab1._eagerHistoryTimer);
    if (tab2._eagerHistoryTimer) clearTimeout(tab2._eagerHistoryTimer);
    if (tabOtherAcc._eagerHistoryTimer) clearTimeout(tabOtherAcc._eagerHistoryTimer);
});
