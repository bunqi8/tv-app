import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadFleetModules() {
    const store = new Map();
    const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
    const ep1 = {
        id: 'ep1',
        name: 'oracle_cloud',
        url: 'https://your-live-bridge.trycloudflare.com/gw_1',
        enabled: true,
        status: 'online',
        ping: 14,
        shieldToken: 'gw_1',
        shieldDate: '2026-DEC-18',
        gistId: '75460000000000000000000000003876',
    };
    const ep2 = {
        id: 'ep2',
        name: 'backup_tunnel',
        url: 'https://your-dns-bridge.trycloudflare.com/gw_2',
        enabled: true,
        status: 'offline',
        _offlineReason: 'tunnel_dns_nxdomain',
    };
    const accounts = [
        {
            id: 'a1',
            login: '202905108',
            nickname: 'Deriv-DemoNoSwap',
            server: 'Deriv-Demo',
            endpointId: 'ep1',
            endpointName: 'oracle_cloud',
            balance: 12877.9,
            equity: 12910.4,
            is_connected: true,
            trade_allowed: true,
            has_dpapi: true,
            async_bridge: { attached: true, ready: true, version: 'v116', stale_sec: 0.04 },
            positions: [{ ticket: 1 }],
        },
        {
            id: 'a2',
            login: '26845513',
            nickname: '5ersBootCamp',
            server: 'FivePercentOnline-Real',
            endpointId: 'ep2',
            endpointName: 'backup_tunnel',
            balance: 5049.84,
            equity: 5049.84,
            is_connected: false,
            trade_allowed: false,
            has_dpapi: true,
        },
    ];
    const notifs = [];
    const sb = {
        window: {},
        localStorage: ls,
        document: { getElementById: () => null },
        TVNotify: { show: (n) => notifs.push(n) },
        MT5ParquetIndex: {
            author: 'bnq-ii',
            getDiscoveryAuthors: () => ['community-ds'],
            bridgeStatus: { enabled: false, completed_symbols: 4, total_symbols: 10, completed_chunks: 12, total_bytes_uploaded: 5242880 },
        },
        MT5API: {
            isConnected: true,
            endpoints: [ep1, ep2],
            accounts,
            wsSockets: new Map([['ep1', { readyState: 1 }]]),
            multiAccountSelection: new Set(['a1']),
            isAccountPaused: () => false,
            getEndpoints: () => [ep1, ep2],
            getActiveEndpoint: () => ep1,
            getEndpointForAccount: (id) => (id === 'a2' ? ep2 : ep1),
            getEndpointGistToken: () => 'pat_tok',
            hasMasterGistToken: () => true,
            getClientVault: () => [{ login: '202905108', server: 'Deriv-Demo', password: 'enc', targetEndpoints: ['ep1'] }],
            getAllCopierLinks: () => [{ source_ticket: 1 }],
        },
        console,
        setTimeout,
        clearTimeout,
    };
    sb.window = sb;
    for (const rel of [
        'public/features/mt5_fleet/styles.js',
        'public/features/mt5_fleet/accounts_view.js',
        'public/features/mt5_fleet/bridges_view.js',
        'public/features/mt5_fleet/parquet_view.js',
        'public/features/mt5_fleet/index.js',
    ]) {
        vm.runInNewContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sb);
    }
    return { sb, accounts, endpoints: [ep1, ep2], notifs };
}

function makeTheme() {
    return {
        isDark: true, bg: '#1e222d', cardBg: '#131722', cardSurface: '#2a2e39',
        border: '#2a2e39', text: '#d1d4dc', textMuted: '#787b86',
        primary: '#2962ff', primarySoft: 'rgba(41,98,255,0.12)', primaryBorder: 'rgba(41,98,255,0.3)',
        success: '#089981', successSoft: 'rgba(8,153,129,0.12)', successBorder: 'rgba(8,153,129,0.3)',
        error: '#f23645', errorSoft: 'rgba(242,54,69,0.12)', errorBorder: 'rgba(242,54,69,0.3)',
        warning: '#ff9800', warningSoft: 'rgba(255,152,0,0.12)', warningBorder: 'rgba(255,152,0,0.3)',
        inputBg: '#131722', inputBorder: '#363c4e', inputText: '#d1d4dc', pillBg: '#2a2e39',
        shadow: 'none',
    };
}

test('TVMt5FleetUI loads cleanly and renders Accounts view with Async EX5, Algo, KPIs, and Search Filter', () => {
    const { sb, accounts, endpoints } = loadFleetModules();
    assert.equal(sb.window.TVMt5FleetUI.isReady(), true);
    const theme = makeTheme();
    const ctx = {
        activeTab: 'fleet',
        viewMode: 'list',
        fleetSearchQuery: '',
        fleetFilter: 'all',
        editingEndpointId: null,
        showAddBridgeForm: false,
        accumulatedOcrText: '',
        isLocalVmBridge: () => false,
        morphGistId: (id) => `${id.slice(0, 4)}....${id.slice(-4)}`,
        getActiveHfAuthor: () => 'bnq-ii',
    };

    const html = sb.window.TVMt5FleetUI.buildModalHtml(ctx, theme, accounts, accounts[0], endpoints, ['community-ds']);
    assert.ok(html.includes('MT5 Fleet Manager'));
    assert.ok(html.includes('Live · WS'));
    assert.ok(html.includes('Async v116'));
    assert.ok(html.includes('Algo ON'));
    assert.ok(html.includes('Dual Vaulted'));
    assert.ok(html.includes('id="mt5-fleet-total-bal"'));
    assert.ok(html.includes('id="mt5-fleet-total-eq"'));
    assert.ok(html.includes('id="tv-fm-acc-search"'));

    // Search filters accounts without breaking summary
    ctx.fleetSearchQuery = '5ers';
    const filteredHtml = sb.window.TVMt5FleetUI.buildModalHtml(ctx, theme, accounts, accounts[0], endpoints, ['community-ds']);
    assert.ok(filteredHtml.includes('5ersBootCamp'));
    assert.equal(filteredHtml.includes('Deriv-DemoNoSwap'), false);
});

test('Bridges view isolates gateway telemetry & DNS Auto-Recover without duplicate HuggingFace block', () => {
    const { sb, accounts, endpoints } = loadFleetModules();
    const theme = makeTheme();
    const ctx = {
        activeTab: 'settings',
        viewMode: 'list',
        editingEndpointId: null,
        showAddBridgeForm: false,
        accumulatedOcrText: '',
        isLocalVmBridge: () => false,
        morphGistId: (id) => `${id.slice(0, 4)}....${id.slice(-4)}`,
        getActiveHfAuthor: () => 'bnq-ii',
    };

    const bridgesHtml = sb.window.TVMt5FleetUI.buildModalHtml(ctx, theme, accounts, accounts[0], endpoints, ['community-ds']);
    assert.ok(bridgesHtml.includes('Global Master GitHub Gist PAT'));
    assert.ok(bridgesHtml.includes('Online (14ms)'));
    assert.ok(bridgesHtml.includes('WS Stream'));
    assert.ok(bridgesHtml.includes('DNS Auto-Recover'));
    // Confirm no duplicate HF archival block leaks into Bridges tab
    assert.equal(bridgesHtml.includes('HUGGING FACE PARQUET ARCHIVAL'), false);
    assert.equal(bridgesHtml.includes('mt5-btn-save-hf-token'), false);

    // Parquet tab carries the dedicated Parquet controls cleanly
    ctx.activeTab = 'parquet';
    const pqHtml = sb.window.TVMt5FleetUI.buildModalHtml(ctx, theme, accounts, accounts[0], endpoints, ['community-ds']);
    assert.ok(pqHtml.includes('Hugging Face Parquet Archival'));
    assert.ok(pqHtml.includes('mt5-btn-save-hf-token'));
    assert.ok(pqHtml.includes('mt5-btn-clean-expired-parquet'));
    assert.ok(pqHtml.includes('community-ds'));
});

test('TVBrokerUIKit and FyersUI render minimal Indicators-style buttons, hover/active CSS, and mobile layout', () => {
    const sb = {
        window: {},
        document: {
            documentElement: { classList: { contains: () => false } },
            body: { classList: { contains: () => false }, appendChild: () => {} },
            getElementById: () => null,
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        console,
        setInterval: () => 0,
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/broker_ui_kit.js'), 'utf8'), sb);
    const theme = makeTheme();
    const fyersCss = sb.window.TVBrokerUIKit.buildFyersCss(theme);
    assert.ok(fyersCss.includes('@media (max-width: 768px)'));
    assert.ok(fyersCss.includes('.tv-bm-btn-primary:hover'));
    assert.ok(fyersCss.includes('.tv-bm-btn:hover:not(:disabled)'));
    assert.ok(fyersCss.includes('.tv-bm-btn-danger:hover'));

    const mt5Css = fs.readFileSync(path.join(ROOT, 'public/features/mt5_fleet/styles.js'), 'utf8');
    assert.ok(mt5Css.includes('@media (max-width: 768px)'));
    assert.ok(mt5Css.includes('.tv-fm-filter-chip'));
    assert.equal(mt5Css.includes('@keyframes tvFmIn'), false);
    assert.equal(fyersCss.includes('@keyframes tvBmIn'), false);
    assert.equal(mt5Css.includes('scale(0.97)'), false);
    assert.equal(fyersCss.includes('scale(0.97)'), false);

    // Pagination helper renders when total > shown and hides when complete
    const pagerHtml = sb.window.TVBrokerUIKit.renderTablePagerHtml(200, 16182, 'tv-bp-hist-more', 'tv-bp-hist-all', theme);
    assert.ok(pagerHtml.includes('200'));
    assert.ok(pagerHtml.includes('16,182'));
    assert.ok(pagerHtml.includes('tv-bp-hist-more'));
    assert.ok(pagerHtml.includes('tv-bp-hist-all'));
    assert.equal(sb.window.TVBrokerUIKit.renderTablePagerHtml(50, 50, 'a', 'b', theme), '');
});

test('MT5Client.deleteAccount archives complete TVBrokerPanel array & IDB history into TVAccountArchiveDB', async () => {
    const store = new Map();
    const fullHistory = [
        { ticket: 1, symbol: 'XAUUSD', profit: 12.5, swap: 0, commission: -0.5, fee: 0, time: 1797610000000 },
        { ticket: 2, symbol: 'EURUSD', profit: -2.0, swap: 0, commission: 0, fee: 0, time: 1797610005000 },
    ];
    let archivedCall = null;
    const sb = {
        window: {},
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        navigator: { onLine: true },
        addEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        TVBrokerPanel: { historyCache: new Map([['acc1', fullHistory]]) },
        TVAccountArchiveDB: {
            getRecords: async () => ({ history: fullHistory }),
            archiveAccount: async (broker, meta, recs) => { archivedCall = { broker, meta, recs }; },
        },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ accounts: [] }) }),
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const api = sb.window.MT5API;
    api.endpoints = [{ id: 'ep1', name: 'oracle', url: 'https://your-live-bridge.trycloudflare.com/gw_1', enabled: true, status: 'online', apiKey: 'k' }];
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', balance: 12877.9, equity: 12877.9, is_connected: true }];
    api.activeAccountId = 'acc1';
    api.syncAccounts = async () => {};

    await api.deleteAccount('acc1', ['ep1']);
    assert.ok(archivedCall);
    assert.equal(archivedCall.broker, 'mt5');
    assert.equal(archivedCall.recs.history.length, 2);
    assert.equal(archivedCall.meta.summary.netPnl, 10);
});

test('MT5Client.fetchOrderHistory fetches unlimited deals (limit=0), prefers IndexedDB cache, and caps localStorage at 300', async () => {
    const store = new Map();
    const seenUrls = [];
    const seenWsReqs = [];
    const sampleDeals = Array.from({ length: 1250 }, (_, i) => ({
        ticket: 900000 + i,
        symbol: 'XAUUSD',
        entry: i % 2 === 0 ? 'IN' : 'OUT',
        type: 'BUY',
        volume: 0.01,
        price: 3650,
        profit: i % 2 === 0 ? 0 : 0.25,
        time: 1797610000000 + i * 1000,
    }));
    let savedToIdb = null;
    const sb = {
        window: {},
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
        document: { visibilityState: 'visible', hidden: false, addEventListener: () => {} },
        navigator: { onLine: true },
        addEventListener: () => {},
        dispatchEvent: () => {},
        console,
        setTimeout: (fn, ms, ...a) => { const id = setTimeout(fn, ms, ...a); id.unref?.(); return id; },
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        URLSearchParams,
        performance,
        AbortController,
        AbortSignal,
        TVAccountArchiveDB: {
            getRecords: async () => ({ history: sampleDeals }),
            saveAccountSnapshot: async (_b, _a, rec) => { savedToIdb = rec.history; },
        },
        fetch: async (url) => {
            seenUrls.push(String(url));
            return { ok: true, status: 200, json: async () => ({ success: true, history: sampleDeals }) };
        },
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/mt5_api.js'), 'utf8'), sb);
    const api = sb.window.MT5API;
    api.endpoints = [{ id: 'ep1', name: 'oracle', url: 'https://your-live-bridge.trycloudflare.com/gw_1', enabled: true, status: 'online', apiKey: 'k' }];
    api.accounts = [{ id: 'acc1', endpointId: 'ep1', login: 202905108, server: 'Deriv-Demo', is_connected: true }];
    api.activeAccountId = 'acc1';
    api.wsRequest = async (_epId, payload) => {
        seenWsReqs.push(payload);
        throw new Error('force REST fallback check');
    };

    const rows = await api.fetchOrderHistory('acc1');
    assert.equal(rows.length, 1250);
    assert.equal(seenWsReqs[0]?.limit, 0);
    assert.ok(seenUrls.some(u => u.includes('limit=0')));
    assert.equal(savedToIdb?.length, 1250);
    const lsCached = JSON.parse(store.get('mt5_history_cache_acc1'));
    assert.equal(lsCached.length, 300);
});
