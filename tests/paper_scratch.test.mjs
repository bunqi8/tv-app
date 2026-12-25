import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeSessionStorage() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        _map: m,
    };
}

function makeMockPaper(tabId = 'tab_abc') {
    const ss = makeSessionStorage();
    const meta = { accounts: [{ id: 'paper_default', name: 'Paper Simulator', currency: 'USD', balance: 100000 }], defaultAccountId: 'paper_default' };
    let tabAcc = 'paper_default';
    let tabMode = false;
    const pt = {
        _meta: meta,
        _hotCache: {},
        _historyMemCache: new Map(),
        _tempLedgerMap: new Map(),
        _statsCache: new Map(),
        _hydratedScopes: new Set(),
        getTabId: () => tabId,
        getTabAccountId: () => tabAcc,
        isTabPaperMode: () => tabMode,
        getAccountById: (id) => meta.accounts.find((a) => a && a.id === (id || tabAcc)) || null,
        getAccounts: () => meta.accounts.map((a) => ({ ...a })),
        _ensureScopeHot(id, sc = 'main') {
            const k = `${id}::${sc}`;
            if (!pt._hotCache[k]) pt._hotCache[k] = { scopeKey: k, accountId: id, scope: sc, balance: 100000, initialBalance: 100000, positions: [], orders: [], nextTicket: 100101 };
            return pt._hotCache[k];
        },
        setTabPaperMode(on, id = null) { tabMode = Boolean(on); if (on && id) tabAcc = id; },
        _syncEngineActiveState() {},
        notifyListeners() {},
    };
    return { pt, ss };
}

test('TVPaperScratch isolates tab-local scratch paper, stays live-tick eligible, and never writes localStorage', () => {
    const src = read('public/features/paper_scratch.js');
    assert.equal(/localStorage\.setItem/.test(src), false, 'Zero localStorage writes allowed');
    assert.ok(src.includes("SCRATCH_PREFIX = 'paper_scratch_'"), 'Must use distinct prefix from paper_temp_ so live ticks still execute');

    const { pt, ss } = makeMockPaper('tab_42');
    let curSym = 'THE 5%ERS:BTCUSD';
    let curServer = 'FivePercentOnline-Real';
    const sb = {
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, JSON,
        sessionStorage: ss,
        setTimeout: () => 0,
        clearTimeout: () => {},
        PaperTrading: pt,
        MT5API: { getActiveAccount: () => ({ server: curServer }) },
        FyersAPI: { getActiveAccount: () => ({ id: 'fy1' }), showToast: () => {} },
        tvWidget: { activeChart: () => ({ symbol: () => curSym }) },
    };
    sb.window = sb; sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(src, sb, { filename: 'paper_scratch.js' });

    const sc = sb.TVPaperScratch;
    const acc = sc.activate({ reset: true, silent: true });
    assert.ok(acc && acc.id.startsWith('paper_scratch_tab_42'));
    assert.equal(acc.ephemeral, true);
    assert.equal(acc.scratch, true);
    assert.equal(acc.currency, 'USD');
    assert.equal(acc.boundSymbol, 'BTCUSD');
    assert.equal(acc.boundServer, 'FivePercentOnline-Real');
    assert.equal(pt.isTabPaperMode(), true);
    assert.ok(ss._map.has(sc.SS_KEY), 'Scratch state saved to tab-local sessionStorage');

    // Empty scratch silently rebinds on ticker change (and switches currency for NSE/FYERS)
    curSym = 'NSE:NIFTY50-INDEX';
    sc.onChartContextChanged();
    const rebound = pt.getAccountById(acc.id);
    assert.equal(rebound.boundSymbol, 'NIFTY50-INDEX');
    assert.equal(rebound.currency, 'INR');
    assert.equal(rebound.boundServer, 'FYERS');

    // With activity, ticker change MUST NOT wipe or silently rebind
    pt._hotCache[`${acc.id}::main`].positions.push({ ticket: 1, lots: 1 });
    assert.equal(sc.hasActivity(acc.id), true);
    curSym = 'THE 5%ERS:XAUUSD';
    sc.onChartContextChanged();
    assert.equal(pt.getAccountById(acc.id).boundSymbol, 'NIFTY50-INDEX', 'Active scratch must preserve bound symbol until Save/Discard');

    // Discard cleans memory + sessionStorage and exits Paper mode
    sc.discard({ silent: true });
    assert.equal(pt.getAccountById(acc.id), null);
    assert.equal(ss._map.has(sc.SS_KEY), false);
    assert.equal(pt.isTabPaperMode(), false);
});

test('TVDockPeek excludes scratch accounts, collapses strategy runs, and fixes clipping/hover bugs', () => {
    const mock = {
        MT5API: { accounts: [{ id: 'm1', nickname: '5ersBootCamp', server: 'FivePercentOnline-Real', is_connected: true }], getActiveAccount: () => ({ id: 'm1' }) },
        FyersAPI: { getAccounts: () => [{ id: 'f1', fyId: 'YA1', displayName: 'Main FY' }], getActiveAccountId: () => 'f1', isAccountExpired: () => false },
        PaperTrading: {
            getAccounts: () => [
                { id: 'paper_scratch_t1', name: 'Scratch · BTCUSD', scratch: true, ephemeral: true, currency: 'USD', balance: 100000 },
                { id: 'paper_temp_strat_x', name: 'Trendline Run', strategyName: 'Trendline', currency: 'USD', balance: 95000 },
                { id: 'paper_default', name: 'Paper Simulator', currency: 'USD', balance: 100000 },
            ],
            getActiveAccount: () => ({ id: 'paper_default' }),
        },
        TVBrokerPanel: {
            getMt5Accounts: () => mock.MT5API.accounts,
            getMt5AccountMetrics: () => ({ equity: 5000, balance: 5100, unrealizedPnl: -100, currencySym: '$', positions: [{}], orders: [] }),
            getBrokerSnapshot: (k) => k === 'fyers'
                ? { connected: true, equity: 6000, balance: 6000, unrealizedPnl: 0, positions: [], orders: [] }
                : { targetAccount: { id: 'paper_default' }, accounts: mock.PaperTrading.getAccounts(), equity: 100000, unrealizedPnl: 0, positions: [], orders: [] },
        },
    };
    const sb = { console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Intl, ...mock };
    sb.window = sb; sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(read('public/features/bottom_dock/dock_peek.js'), sb, { filename: 'dock_peek.js' });

    const all = sb.TVDockPeek.buildPeekRows('all');
    assert.equal(all.some((r) => r.id.startsWith('paper_scratch_')), false, 'Scratch must NEVER appear in All Accounts');
    const paper = all.filter((r) => r.broker === 'paper');
    assert.equal(paper.length, 2);
    assert.equal(paper[0].id, 'paper_default', 'Manual Paper Simulator must sort ahead of strategy runs');
    assert.equal(paper[1].isStrat, true, 'Strategy run must be flagged for collapse');

    const ds = read('public/features/bottom_dock/dock_styles.js');
    assert.ok(ds.includes('flex-shrink: 0; box-sizing: border-box;') && ds.includes('.tv-de-pk-row.tv-de-pk-hidden { display: none !important; }'), 'dock_styles must prevent top-row clipping');

    const asw = read('public/features/account_switcher_ui.js');
    assert.ok(asw.includes('#tv-acc-sw-paper-box #tv-paper-sw-enter:hover { background: rgba(124,58,237,0.12) !important;'), 'Use Paper Here hover must beat .tv-pm-pri:hover specificity (no purple-on-blue)');

    const pa = read('public/features/paper_accounts.js');
    assert.ok(pa.includes("const isEphemeralPaperId = (id)") && !pa.includes("isEphemeralPaperId(acc.id)) return;"), 'paper_accounts must keep live tick fills enabled for paper_scratch_ while skipping persistence');
    assert.ok(pa.includes("if (String(acc.id || '').startsWith('paper_temp_')) return;"), 'live tick guard must remain scoped strictly to paper_temp_*');
});
