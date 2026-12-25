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

    // Flat accounts (posCount === 0) with stale/transient pnl mismatch must never corrupt exposure pill
    const flatGlitch = loadModule('public/features/bottom_dock/dock_peek.js', {
        MT5API: { accounts: [{ id: 'm1', balance: 99625, equity: 41925, is_connected: true }], getActiveAccount: () => ({ id: 'm1' }) },
        FyersAPI: { getAccounts: () => [], getActiveAccountId: () => '', isAccountExpired: () => false },
        TVBrokerPanel: {
            getMt5Accounts: () => [{ id: 'm1', currency: 'USD' }],
            getMt5AccountMetrics: () => ({ equity: 41925, unrealizedPnl: -57700, currencySym: '$', positions: [], orders: [] }),
            getBrokerSnapshot: () => ({ connected: true, unrealizedPnl: -12000, positions: [] }),
        },
    }).TVDockPeek.buildExposureSummary();
    assert.equal(flatGlitch.hasUsd, false);
    assert.equal(flatGlitch.hasInr, false);

    // Fyers modal z-index matches MT5 Fleet Manager (above crosshair rail 10045), and fetchBars hoists pathAndQuery outside try
    const fyersUi = read('public/fyers_ui.js');
    assert.ok(fyersUi.includes('z-index: 999999;'), 'Fyers modal must sit above crosshair quick rail (10045)');
    const mt5Api = read('public/mt5_api.js');
    const fbIdx = mt5Api.indexOf('async fetchBars(');
    const tryIdx = mt5Api.indexOf('// 2. HTTP REST fallback', fbIdx);
    const pqIdx = mt5Api.indexOf('const pathAndQuery =', tryIdx);
    const innerTryIdx = mt5Api.indexOf('try {', tryIdx);
    assert.ok(pqIdx > tryIdx && pqIdx < innerTryIdx, 'pathAndQuery must be hoisted above try so Gist recovery retry does not throw ReferenceError');

    // Unified switcher: exact currency formatting, 'all' rows across brokers, and SS2 flex row preservation
    assert.equal(pk.formatExactMoney(94484.72, '$'), '$94,484.72');
    assert.equal(pk.formatExactMoney(-135.9, '$', true), '−$135.90');
    assert.equal(pk.formatExactMoney(100000, '₹'), '₹1,00,000.00');
    const allRows = pk.buildPeekRows('all');
    assert.equal(allRows.length, 4);
    assert.deepEqual([...new Set(allRows.map((r) => r.broker))].sort(), ['fyers', 'mt5', 'paper']);
    const aswSrc = read('public/features/account_switcher_ui.js');
    assert.ok(aswSrc.includes("r.style.display = visible ? 'flex' : 'none'"), 'account_switcher_ui must keep display:flex on visible rows');

    // Regression guards: preserve last-used dock tab on collapse, remove order_ui_kit override on #broker-manager-modal, and keep Fyers avatar blue during boot grace
    const bdSrc = read('public/features/bottom_dock.js');
    const colIdx = bdSrc.indexOf('collapse(reason =');
    const colBody = bdSrc.slice(colIdx, colIdx + 550);
    assert.ok(!colBody.includes('this.userSelectedTabId = null;'), 'collapse() must preserve userSelectedTabId so closing dock keeps last-used tab');
    const oukSrc = read('public/features/order_ui_kit.js');
    assert.ok(!oukSrc.includes('#broker-manager-modal > div'), 'order_ui_kit must not override #broker-manager-modal mobile full-screen sheet');
    const chOvSrc = read('public/features/connection_health/ui_overlay.js');
    assert.ok(chOvSrc.includes('inBootGrace') && chOvSrc.includes('orderWsConnecting: true'), 'syncHeaderAvatars must respect boot grace so Fyers avatar does not flash amber');
});

test('dock_styles.js provides left-grouped desktop tabs, flat borderless mobile 4-slot bar, Tools sheet, and single dot', () => {
    const css = read('public/features/bottom_dock/dock_styles.js');
    const pk = read('public/features/bottom_dock/dock_peek.js');
    const accMenu = read('public/features/broker_panel_account_menu.js');
    assert.ok(css.includes('env(safe-area-inset-bottom'), 'must reserve OS gesture navigation safe area');
    assert.ok(css.includes('height: 44px !important'), 'flat mobile bar must stay sleek 44px');
    assert.ok(css.includes('border: none !important') && css.includes('border-radius: 0 !important'), 'mobile tabs must be flat borderless segments (no box soup)');
    assert.ok(css.includes('#tv-de-mob-tools-btn'), 'mobile must expose ••• Tools button');
    assert.ok(css.includes('#tv-de-tab-toggle-btn'), 'desktop must expose 1-click collapse/expand tab toggle');
    assert.ok(css.includes('[data-de-collapsed="1"]'), 'must define icon-only collapsed tab state');
    assert.ok(css.includes('#tv-bottom-dock #tv-dock-status-slot'), 'mobile must hide reparented #tv-dock-status-slot inside #tv-dock-tabs');
    assert.ok(pk.includes('Console & Diagnostics') && pk.includes('Deploy & Branches'), 'Tools sheet must expose Console and Deploy status');
    assert.ok(pk.includes('data-tabmode'), 'Tools sheet must expose Auto/Focus/Expand All tab mode toggle');
    assert.ok(!accMenu.includes('.tv-dock-tab-btn::before'), 'legacy ::before dot must be removed from broker_panel_account_menu.js');
    assert.ok(css.includes('.tv-dock-tab-btn.tv-de-has-dot::before { display: none !important;'), 'must guard against duplicate ::before dots');
    assert.ok(css.includes('z-index: 100085'), 'sheets must sit above crosshair quick rail (10045)');
    assert.ok(css.includes('.tv-bp-mob-kpis-btn > span:first-child { display: none !important; }'), 'open mobile broker header must deduplicate Eq so Hedge fits unclipped');
    const mcb = read('public/features/market_closed_badge.js');
    assert.ok(mcb.includes('@media (max-width: 560px)') && mcb.includes('.tv-mc-lbl { display: none; }'), 'mobile market status badge must collapse to dot so it never overlaps 5y/1y/6m');
});

test('TVDockEnhance.computeTabLayout dynamically expands active/priority tabs & collapses overflow to icon chips', () => {
    let lsWrites = 0;
    const { TVDockEnhance: de } = loadModule('public/features/bottom_dock/dock_enhance.js', {
        localStorage: { getItem: () => null, setItem: () => { lsWrites++; } },
    });
    const ids = ['fyers', 'mt5', 'paper'];
    const req = { fyers: 185, mt5: 230, paper: 215 };

    // Phone (342px after Tools button): strictly 1 active tab expanded, others icon-only
    const phone = de.computeTabLayout({ tabIds: ids, activeTabId: 'mt5', chartBrokerId: 'fyers', availableWidthPx: 342, tabMode: 'auto', requiredWidths: req, chipWidth: 44, gapPx: 0 });
    assert.deepEqual([...phone.expanded], ['mt5']);
    assert.deepEqual([...phone.collapsed].sort(), ['fyers', 'paper']);

    // Medium width (580px): wait >560px threshold allows 2 expanded (active + chartBroker) + 1 icon chip
    const med = de.computeTabLayout({ tabIds: ids, activeTabId: 'paper', chartBrokerId: 'mt5', availableWidthPx: 580, tabMode: 'auto', requiredWidths: req, chipWidth: 44, gapPx: 4 });
    assert.deepEqual([...med.expanded].sort(), ['mt5', 'paper']);
    assert.deepEqual([...med.collapsed], ['fyers']);

    // Desktop (900px): all 3 fit expanded
    const desk = de.computeTabLayout({ tabIds: ids, activeTabId: 'fyers', chartBrokerId: 'mt5', availableWidthPx: 900, tabMode: 'auto', requiredWidths: req, chipWidth: 36, gapPx: 4 });
    assert.deepEqual([...desk.expanded].sort(), ['fyers', 'mt5', 'paper']);
    assert.equal(desk.collapsed.size, 0);

    // Explicit compact mode collapses inactive even on wide desktop
    const comp = de.computeTabLayout({ tabIds: ids, activeTabId: 'mt5', chartBrokerId: 'fyers', availableWidthPx: 1400, tabMode: 'compact', requiredWidths: req });
    assert.deepEqual([...comp.expanded], ['mt5']);
    assert.deepEqual([...comp.collapsed].sort(), ['fyers', 'paper']);

    // Explicit expanded mode expands all even on narrow phone
    const exp = de.computeTabLayout({ tabIds: ids, activeTabId: 'mt5', chartBrokerId: 'fyers', availableWidthPx: 320, tabMode: 'expanded', requiredWidths: req });
    assert.deepEqual([...exp.expanded].sort(), ['fyers', 'mt5', 'paper']);
    assert.equal(exp.collapsed.size, 0);

    // Pure layout computation never writes to localStorage (no cross-tab IPC spam)
    assert.equal(lsWrites, 0);
});

test('bottom_dock.js lazily wires TVDockEnhance and stays under gesture-safe dock height math', () => {
    const bd = read('public/features/bottom_dock.js');
    assert.ok(bd.includes("features/bottom_dock/dock_enhance.js"), 'must lazy-load dock_enhance.js');
    assert.ok(bd.includes('window.TVDockEnhance?.getEffectiveStripHeight'), 'syncLayout must match gesture-safe strip height');
    assert.ok(bd.includes('window.TVDockEnhance?.enhanceTab'), 'must enhance tab buttons in-place');
    assert.ok(bd.includes('window.TVDockEnhance?.renderContextBar'), 'must render right-side context bar');
});

test('TVDockEnhance.buildTabDetailRight fills active tab meta, labels counts cleanly, and dock_peek stops propagation', () => {
    const { TVDockEnhance: de } = loadModule('public/features/bottom_dock/dock_enhance.js');
    const { TVDockPeek: pk } = loadModule('public/features/bottom_dock/dock_peek.js');
    const mt5 = de.buildTabDetailRight({
        id: 'mt5',
        tab: { badge: '3', otherActiveCount: 1 },
        mt5Metrics: { currencySym: '$', balance: 5120.33, unrealizedPnl: -135.9, positions: [{}, {}, {}], orders: [] },
        formatMoney: pk.formatCompactMoney,
    });
    assert.equal(mt5.badgeText, '3P');
    assert.equal(mt5.otherChip, '+1');
    assert.match(mt5.rightMeta, /^-2\.7% · Bal \$5,120$/);
    assert.equal(mt5.rightMetaColor, '#f23645');

    const fyersFlat = de.buildTabDetailRight({
        id: 'fyers',
        tab: { badge: '', otherActiveCount: 0 },
        snap: { positions: [], orders: [], holdings: [], unrealizedPnl: 0, balance: 6323.85, equity: 6323.85 },
        formatMoney: pk.formatCompactMoney,
    });
    assert.equal(fyersFlat.rightMeta, 'View-Only · Flat');

    const paperOther = de.buildTabDetailRight({
        id: 'paper',
        tab: { badge: '3', otherActiveCount: 1 },
        snap: { positions: [], balance: 100000, unrealizedPnl: 0, currencySym: '$', activeOverview: { otherSummaryText: 'Trendline: 3P/0O' } },
        formatMoney: pk.formatCompactMoney,
    });
    assert.equal(paperOther.badgeText, '3P');
    assert.equal(paperOther.otherChip, '+1');
    assert.equal(paperOther.rightMeta, 'Other: 3P/0O');

    const peekSrc = read('public/features/bottom_dock/dock_peek.js');
    assert.ok(peekSrc.includes("card.addEventListener('pointerdown', (e) => e.stopPropagation())"), 'must stop pointerdown bubble on sheet');
    assert.ok(peekSrc.includes("const act = el.dataset.tool;") && peekSrc.includes('e.stopPropagation();'), 'Deploy & Branches click must not bubble to document outside-closer');

    const bsSrc = read('public/build_status.js');
    assert.ok(bsSrc.includes('skipPreviews: true'), 'togglePopover must not double-fetch previews.json');
});
