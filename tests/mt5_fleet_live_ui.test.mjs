import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadFleetUi(mockState) {
    const mockEl = { querySelectorAll: () => [{}, {}], querySelector: () => null };
    const ctx = {
        console,
        setInterval: () => 1,
        clearInterval: () => {},
        document: {
            getElementById: () => mockEl,
            activeElement: null,
        },
        MT5API: mockState.api,
        TVConnectionHealth: mockState.health,
        TVMt5FleetStyles: { SVG: { bolt: '', accounts: '', bridges: '', parquet: '', close: '' }, buildCss: () => '' },
        TVMt5FleetAccountsView: { renderAccountsHtml: () => '' },
        TVMt5FleetBridgesView: { renderBridgesHtml: () => '' },
        TVMt5FleetParquetView: { renderParquetHtml: () => '' },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    const code = fs.readFileSync(new URL('../public/features/mt5_fleet/index.js', import.meta.url), 'utf8');
    vm.runInContext(code, ctx);
    return ctx.TVMt5FleetUI;
}

test('TVMt5FleetUI.syncListModalLive re-renders immediately on status change and fast-paths balance ticks', () => {
    let accs = [
        { id: 'mqd', login: 1, server: 'MetaQuotes-Demo', is_connected: true, trade_allowed: false, balance: 1000, equity: 1000 },
        { id: '5ers', login: 2, server: 'FivePercentOnline-Real', is_connected: false, trade_allowed: false, balance: 5000, equity: 4900 },
    ];
    const api = {
        accounts: accs,
        getEndpoints: () => [{ id: 'ep1', enabled: true, status: 'online', ping: 200 }],
        getActiveAccount: () => accs[1],
        isAccountPaused: () => false,
        wsSockets: new Map([['ep1', { readyState: 1 }]]),
    };
    const health = {
        getFleetSummary: () => {
            const online = accs.filter((a) => a.is_connected).length;
            return { online, total: accs.length };
        },
        evaluateMt5Health: (_a, acc) => {
            const t = acc || accs[1];
            return t.is_connected ? { state: 'online', label: 'Live · WS' } : { state: 'offline', label: 'Acc Offline' };
        },
    };
    const ui = loadFleetUi({ api, health });
    let renders = 0, inPlace = 0;
    const modalCtx = {
        modalId: 'mt5-fleet-modal',
        isOpen: true,
        viewMode: 'list',
        getTheme: () => ({}),
        renderModal: () => { renders++; modalCtx._lastFleetLiveSig = ui.computeLiveSignature(modalCtx); },
        updateFleetCardsInPlace: () => { inPlace++; },
    };
    modalCtx._lastFleetLiveSig = ui.computeLiveSignature(modalCtx);

    // Pure balance/equity tick -> fast-path in-place, NO full re-render
    accs[1].equity = 4950;
    assert.equal(ui.syncListModalLive(modalCtx), false);
    assert.equal(renders, 0);
    assert.equal(inPlace, 1);

    // Account comes online -> MUST re-render modal immediately (updates Acc Offline -> Live · WS + header + Algo button)
    accs[1].is_connected = true;
    accs[1].trade_allowed = true;
    assert.equal(ui.syncListModalLive(modalCtx), true);
    assert.equal(renders, 1);
    assert.equal(inPlace, 1);

    // Subsequent balance tick after status settled -> fast-path again
    accs[1].equity = 4960;
    assert.equal(ui.syncListModalLive(modalCtx), false);
    assert.equal(renders, 1);
    assert.equal(inPlace, 2);
});
