import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Modal = require(path.join(ROOT, 'public/features/paper_account_modal.js'));
const StratModal = require(path.join(ROOT, 'public/features/paper_account_modal/strategy_modal.js'));
const NormalExtras = require(path.join(ROOT, 'public/features/paper_account_modal/normal_extras.js'));

test('TVPaperAccountModal routes strategy accounts separately from manual Paper accounts', () => {
    assert.equal(Modal.isStrategyAccount({ id: 'paper_temp_strat_x_deriv_xauusd_5' }), true);
    assert.equal(Modal.isStrategyAccount({ id: 'paper_custom', persistentSandbox: true }), true);
    assert.equal(Modal.isStrategyAccount({ id: 'paper_default' }), false);
    assert.equal(Modal.isStrategyAccount(null), false);

    const src = fs.readFileSync(path.join(ROOT, 'public/features/paper_account_modal.js'), 'utf8');
    assert.ok(src.includes('TVPaperAccountModalStrategy.open'));
    assert.ok(src.includes('options._subLoaded'), 'submodule preload must guard against infinite recursion');
});

test('TVPaperAccountModalStrategy builds 3 isolated mode rows across HL and TV snapshots', () => {
    const mockStore = {
        getAccountModesSummarySync: () => ({
            bt: { hl: { signalCount: 120000, sizeBytes: 8500000, summary: { endingEquity: 95488.66 }, syncState: 'deep_warmup' }, tv: null },
            live: { hl: null, tv: { signalCount: 12, sizeBytes: 1200, summary: { endingEquity: 100200 }, syncState: 'synced' } },
            replay: { hl: null, tv: null },
        }),
    };
    const rows = StratModal.buildModeRows('paper_temp_strat_x', mockStore, null);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].badge, 'BT');
    assert.equal(rows[0].hasData, true);
    assert.equal(rows[0].hl.signalCount, 120000);
    assert.equal(rows[1].badge, 'LIVE');
    assert.equal(rows[1].hasData, true);
    assert.equal(rows[1].tv.signalCount, 12);
    assert.equal(rows[2].badge, 'RPL');
    assert.equal(rows[2].hasData, false);
});

test('TVPaperAccountModalNormalExtras renders Live+Replay by default and unlocks BT when active', () => {
    const eng = {
        getAccountSummary: (id, sc) => ({ balance: sc === 'replay' ? 99500 : 100000, equity: sc === 'replay' ? 99500 : 100000, floatingPnl: 0, openPositionsCount: 0, pendingOrdersCount: 0 }),
    };
    const fmt = (n, c) => `${c === 'INR' ? '₹' : '$'}${Number(n).toLocaleString('en-US')}`;
    const h2 = NormalExtras.renderLedgersSectionHtml({ id: 'paper_default', currency: 'USD', replayPermission: 'both_isolated' }, eng, fmt);
    assert.ok(h2.includes('Isolated Ledgers (2)'));
    assert.ok(h2.includes('Live Ledger') && h2.includes('Replay Ledger') && !h2.includes('Backtest (BT)'));

    const h3 = NormalExtras.renderLedgersSectionHtml({ id: 'paper_default', currency: 'USD', replayPermission: 'all_isolated' }, eng, fmt);
    assert.ok(h3.includes('Isolated Ledgers (3)') && h3.includes('Backtest (BT)'));

    const bpSrc = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(bpSrc.includes("startsWith('paper_temp_') ? 'Account' : 'Rules'"), 'Rules button must say Account for Strategy Accounts');
});

test('UX polish guards: USD hides FYERS taxes, Save disables when clean, Strategy modal offers Full Rerun, pin owner uses accountIds', () => {
    const modalSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_account_modal.js'), 'utf8');
    const stratSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_account_modal/strategy_modal.js'), 'utf8');
    const phpSrc = fs.readFileSync(path.join(ROOT, 'public/features/paper_history_prefetch.js'), 'utf8');
    assert.ok(modalSrc.includes('isInr ? [') && modalSrc.includes("if (vals.currency !== 'INR' && vals.feeMode !== 'custom_lot')"), 'FYERS taxes must hide on non-INR accounts');
    assert.ok(modalSrc.includes("${dirty ? '' : 'disabled'}") && modalSrc.includes('saveKeepBtn.disabled = !d'), 'Save button must disable when clean');
    assert.ok(modalSrc.includes('Ledgers &amp; Replay Mode') && modalSrc.includes('Wipe All Ledgers'), 'Scope & Wipe labels must be unambiguous');
    assert.ok(stratSrc.includes('data-sm-rerun') && stratSrc.includes('↻ Full Rerun') && stratSrc.includes('Copy Rules to Manual Paper'), 'Strategy modal must expose Full Rerun on warnings and clarify Copy Rules');
    assert.ok(phpSrc.includes('pinInfo?.accountIds'), 'coverage table pin chip must read accountIds (not nonexistent owners)');
    assert.ok(!modalSrc.includes('.pm-kpi:last-child strong'), 'pin hydration must update Strategy & Cache tab badge, never overwrite OPEN / ORD KPI');
});
