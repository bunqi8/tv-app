import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadModule(rel, extra = {}) {
    const sb = {
        console, Date, Math, Number, String, Boolean, Array, Map, Set, Object, RegExp, Intl,
        ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(read(rel), sb, { filename: rel });
    return sb;
}

test('TVDockPeek.formatCompactMoney formats USD/INR values cleanly for mobile tabs', () => {
    const { TVDockPeek: pk } = loadModule('public/features/bottom_dock/dock_peek.js');
    assert.equal(pk.formatCompactMoney(100000, '₹'), '₹100K');
    assert.equal(pk.formatCompactMoney(4984.43, '$'), '$4,984');
    assert.equal(pk.formatCompactMoney(-135.9, '$', true), '−$135.9');
    assert.equal(pk.formatCompactMoney(1250000, '$'), '$1.25M');
    assert.equal(pk.formatCompactMoney(15000000, '₹'), '₹1.5Cr');
});

test('TVDockPeek.buildPeekRows & buildExposureSummary keep USD and INR strictly separate', () => {
    const mock = {
        MT5API: {
            accounts: [
                { id: 'm1', login: '111', nickname: '5ersBootCamp', server: 'FivePercentOnline-Real', is_connected: true },
                { id: 'm2', login: '222', nickname: 'Deriv', server: 'Deriv-Demo', is_connected: true },
            ],
            getActiveAccount: () => ({ id: 'm1' }),
        },
        FyersAPI: {
            getAccounts: () => [{ id: 'f1', fyId: 'FY12345', displayName: 'Fyers Main' }],
            getActiveAccountId: () => 'f1',
            isAccountExpired: () => false,
        },
        PaperTrading: {
            getAccounts: () => [{ id: 'p1', name: 'Trendline Touch', currency: 'INR', balance: 100000, positions: [{ id: 1 }] }],
            getActiveAccount: () => ({ id: 'p1' }),
        },
        TVBrokerPanel: {
            getMt5Accounts: () => mock.MT5API.accounts,
            getMt5AccountMetrics: (a) => a.id === 'm1'
                ? { equity: 4984.43, unrealizedPnl: -135.9, currencySym: '$', positions: [{}, {}, {}], orders: [] }
                : { equity: 10000, unrealizedPnl: 50, currencySym: '$', positions: [{}], orders: [] },
            getBrokerSnapshot: (k) => k === 'fyers'
                ? { connected: true, equity: 6323.85, unrealizedPnl: 250, positions: [{ netQty: 50 }], orders: [] }
                : { targetAccount: { id: 'p1' }, accounts: mock.PaperTrading.getAccounts(), equity: 100000, unrealizedPnl: 0, positions: [{ id: 1 }], orders: [] },
        },
    };
    const { TVDockPeek: pk } = loadModule('public/features/bottom_dock/dock_peek.js', mock);
    const mt5 = pk.buildPeekRows('mt5');
    assert.equal(mt5.length, 2);
    assert.equal(mt5[0].label, '5ersBootCamp');
    assert.equal(mt5[0].active, true);
    const paper = pk.buildPeekRows('paper');
    assert.equal(paper[0].statusLabel, 'SIM');
    const exp = pk.buildExposureSummary();
    assert.equal(exp.hasUsd, true);
    assert.equal(exp.hasInr, true);
    assert.ok(Math.abs(exp.usdPnl - (-85.9)) < 0.01);
    assert.equal(exp.inrPnl, 250);
});

test('dock_styles.js provides left-grouped desktop tabs, violet Paper SIM, explicit +N chip, and compact gesture-safe mobile dock', () => {
    const css = read('public/features/bottom_dock/dock_styles.js');
    assert.ok(css.includes('env(safe-area-inset-bottom'), 'must reserve OS gesture navigation safe area');
    assert.ok(css.includes('height: 36px !important'), 'compact mobile strip tabs must keep crisp 2-line 36px height');
    assert.ok(css.includes('margin-left: 0 !important'), 'desktop tabs must group cleanly on the left');
    assert.ok(css.includes('.tv-de-sim-tag'), 'Paper tab must keep explicit SIM visual tag');
    assert.ok(css.includes('.tv-de-other-chip'), 'other-account count must use explicit +N chip');
    assert.ok(css.includes('.tv-de-mob-view') && css.includes('.tv-de-mbdg'), 'mobile tabs must use dedicated non-overlapping 2-line view with inline badge');
    assert.ok(css.includes('#tv-de-swipe-handle'), 'closed mobile dock must show swipe-up grabber handle');
    assert.ok(css.includes('z-index: 100085'), 'Quick-Peek sheet must sit above crosshair quick rail (10045)');
    assert.ok(css.includes('#tv-bottom-dock #tv-dock-status-slot'), 'mobile dock must hide status pills both closed and open so tabs never squish');
    assert.ok(css.includes('.tv-dock-tab-btn.tv-de-has-dot::before { display: none !important;'), 'must suppress legacy broker_panel_account_menu ::before dot');
    assert.ok(css.includes('.tv-bp-mob-kpis-btn > span:first-child { display: none !important; }'), 'open mobile broker header must deduplicate Eq so Hedge fits unclipped');
    const mcb = read('public/features/market_closed_badge.js');
    assert.ok(mcb.includes('@media (max-width: 560px)') && mcb.includes('.tv-mc-lbl { display: none; }'), 'mobile market status badge must collapse to dot so it never overlaps 5y/1y/6m');
});

test('bottom_dock.js lazily wires TVDockEnhance and stays under gesture-safe dock height math', () => {
    const bd = read('public/features/bottom_dock.js');
    assert.ok(bd.includes("features/bottom_dock/dock_enhance.js"), 'must lazy-load dock_enhance.js');
    assert.ok(bd.includes('window.TVDockEnhance?.getEffectiveStripHeight'), 'syncLayout must match gesture-safe strip height');
    assert.ok(bd.includes('window.TVDockEnhance?.enhanceTab'), 'must enhance tab buttons in-place');
    assert.ok(bd.includes('window.TVDockEnhance?.renderContextBar'), 'must render right-side context bar');
});
