import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Menu = require(path.join(ROOT, 'public/features/broker_panel_account_menu.js'));

test('TVBrokerAccountMenu sorts Active -> Running -> Ready -> Locked and filters 100+ Paper accounts cleanly', () => {
    const accounts = [];
    for (let i = 1; i <= 100; i++) {
        accounts.push({
            id: `p_${i}`,
            name: `Paper Account ${i}`,
            currency: 'INR',
            equity: 100000 + i,
            totalAllPos: i === 42 ? 3 : (i === 7 ? 1 : 0),
            totalAllOrd: i === 42 ? 2 : (i === 15 ? 1 : 0),
            replayPermission: i % 3 === 0 ? 'replay_only' : 'both_isolated',
        });
    }
    globalThis.PaperTrading = {
        isAccountEligibleForChart: (id) => ({ ok: id !== 'p_7' && id !== 'p_99', reason: 'Locked on chart' }),
    };
    globalThis.TVIndicatorStrategy = {
        getConfigSync: (id) => id === 'p_42' ? { enabled: true, indicatorName: 'SuperTrend Custom' } : null,
    };

    const items = Menu.buildItems('paper', {
        accounts,
        activeAccountId: 'p_50',
        targetAccount: { id: 'p_50' },
        currencySym: '₹',
    });

    assert.equal(items.length, 100);
    // Selected/Active pinned first
    assert.equal(items[0].id, 'p_50');
    assert.equal(items[0].isActive, true);
    // Highest running positions/orders next (p_42 has 3 pos + 2 ord + Strategy)
    assert.equal(items[1].id, 'p_42');
    assert.equal(items[1].posCnt, 3);
    assert.equal(items[1].ordCnt, 2);
    assert.equal(items[1].hasStrategy, true);
    // Next running (p_7 has 1 pos, p_15 has 1 ord)
    assert.equal(items[2].id, 'p_7');
    assert.equal(items[3].id, 'p_15');
    // Locked without positions sinks to bottom
    assert.equal(items[items.length - 1].id, 'p_99');
    assert.equal(items[items.length - 1].locked, true);

    assert.equal(Menu.filterItems(items, 'running', '').length, 3);
    assert.equal(Menu.filterItems(items, 'locked', '').length, 2);
    assert.equal(Menu.filterItems(items, 'ready', '').length, 98);
    assert.equal(Menu.filterItems(items, 'all', 'account 42').length, 1);
    assert.equal(Menu.filterItems(items, 'all', 'account 42')[0].id, 'p_42');
});

test('TVBrokerAccountMenu.handleSetActive blocks locked Paper accounts with clear toast and switches eligible ones', async () => {
    const toasts = [];
    let selected = null;
    globalThis.FyersAPI = { showToast: (msg, type) => toasts.push({ msg, type }) };
    globalThis.PaperTrading = {
        isAccountEligibleForChart: (id) => id === 'p_locked' ? { ok: false, reason: 'Bound to NIFTY50-INDEX only' } : { ok: true },
        selectTabAccount: (id) => { selected = id; },
        isTabPaperMode: () => false,
    };
    const panel = { inspectedPaperAccountId: 'p_locked', confirmActionKey: 'x', renderOrPatch: () => {}, syncBadgesToDock: () => {} };

    await Menu.handleSetActive(panel, 'paper', { targetAccount: { id: 'p_locked', name: 'NIFTY Replay' } });
    assert.equal(selected, null);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].type, 'warning');
    assert.match(toasts[0].msg, /Bound to NIFTY50-INDEX only/);

    await Menu.handleSetActive(panel, 'paper', { targetAccount: { id: 'p_ok', name: 'Paper 2' } });
    assert.equal(selected, 'p_ok');
    assert.equal(panel.inspectedPaperAccountId, null);
    assert.equal(toasts[1].type, 'success');
});

test('TVBrokerAccountMenu.renderHeaderStatusHtml distinguishes active chart broker vs other-market default while Paper works on any chart', () => {
    const theme = { accent: '#2962ff', muted: '#64748b', text: '#0f172a', border: '#cbd5e1' };
    // FYERS chart open
    globalThis.TradingEngine = { getActiveBrokerKey: () => 'fyers' };

    // FYERS active account -> green Active
    assert.match(Menu.renderHeaderStatusHtml('fyers', { targetAccount: { id: 'f1' }, isInspectingOther: false }, theme), />Active</);
    // MT5 default account on FYERS chart -> slate MT5 Default (NOT Active!)
    const mt5Def = Menu.renderHeaderStatusHtml('mt5', { targetAccount: { id: 'm1' }, isInspectingOther: false }, theme);
    assert.match(mt5Def, />MT5 Default</);
    assert.doesNotMatch(mt5Def, />Active</);
    // MT5 inspecting another account on FYERS chart -> MT5 Only + Set Default (NOT Set Active!)
    const mt5Oth = Menu.renderHeaderStatusHtml('mt5', { targetAccount: { id: 'm2' }, isInspectingOther: true }, theme);
    assert.match(mt5Oth, />MT5 Only</);
    assert.match(mt5Oth, />Set Default</);
    assert.doesNotMatch(mt5Oth, />Set Active</);
    // Paper on FYERS chart (Paper OFF) -> Set Active (works on ANY chart!)
    assert.match(Menu.renderHeaderStatusHtml('paper', { targetAccount: { id: 'p1' }, isInspectingOther: false }, theme), />Set Active</);

    // Paper ON -> active shows Active, inspecting shows Inspecting/Back/Set Active
    globalThis.TradingEngine = { getActiveBrokerKey: () => 'paper' };
    assert.match(Menu.renderHeaderStatusHtml('paper', { targetAccount: { id: 'p1' }, isInspectingOther: false }, theme), />Active</);
    assert.match(Menu.renderHeaderStatusHtml('paper', { targetAccount: { id: 'p2' }, isInspectingOther: true }, theme), />Inspecting<.*>Set Active</);
});

test('TVBrokerAccountMenu.getHeaderState stays strictly consistent across all tab transitions (FYERS <-> MT5 <-> Paper)', () => {
    const snapSame = { targetAccount: { id: 'a1' }, isInspectingOther: false };
    const snapOther = { targetAccount: { id: 'a2' }, isInspectingOther: true };

    // On FYERS chart (Paper OFF)
    globalThis.TradingEngine = { getActiveBrokerKey: () => 'fyers' };
    assert.deepEqual(Menu.getHeaderState('fyers', snapSame), { mode: 'broker_active', label: 'Active', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('fyers', snapOther), { mode: 'broker_inspect', label: 'Inspecting', showExitPaper: false, showBack: true, actionLabel: 'Set Active' });
    assert.deepEqual(Menu.getHeaderState('mt5', snapSame), { mode: 'other_default', label: 'MT5 Default', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('mt5', snapOther), { mode: 'other_inspect', label: 'MT5 Only', showExitPaper: false, showBack: true, actionLabel: 'Set Default' });
    assert.deepEqual(Menu.getHeaderState('paper', snapSame), { mode: 'paper_off', label: 'Set Active', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('paper', snapOther), { mode: 'paper_off', label: 'Set Active', showExitPaper: false, showBack: false });

    // Activate Paper on FYERS chart -> both FYERS and MT5 flip to Default, Paper shows Active + Exit Paper
    globalThis.TradingEngine = { getActiveBrokerKey: () => 'paper' };
    assert.deepEqual(Menu.getHeaderState('paper', snapSame), { mode: 'paper_active', label: 'Active', showExitPaper: true, showBack: false });
    assert.deepEqual(Menu.getHeaderState('paper', snapOther), { mode: 'paper_inspect', label: 'Inspecting', showExitPaper: false, showBack: true });
    assert.deepEqual(Menu.getHeaderState('fyers', snapSame), { mode: 'other_default', label: 'FYERS Default', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('mt5', snapSame), { mode: 'other_default', label: 'MT5 Default', showExitPaper: false, showBack: false });

    // Exit Paper on MT5 chart -> MT5 becomes Active, FYERS is Default, Paper is Set Active
    globalThis.TradingEngine = { getActiveBrokerKey: () => 'mt5' };
    assert.deepEqual(Menu.getHeaderState('mt5', snapSame), { mode: 'broker_active', label: 'Active', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('fyers', snapSame), { mode: 'other_default', label: 'FYERS Default', showExitPaper: false, showBack: false });
    assert.deepEqual(Menu.getHeaderState('paper', snapSame), { mode: 'paper_off', label: 'Set Active', showExitPaper: false, showBack: false });
});
