import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Store = require(path.join(ROOT, 'public/features/indicator_strategy/snapshot_store.js'));
const BD = require(path.join(ROOT, 'public/features/indicator_strategy/broker_defaults.js'));
const BAMD = require(path.join(ROOT, 'public/features/broker_account_menu_details.js'));

test('broker_defaults locks MT5 bound accounts to USD/MT5 even when FYERS spec or NIFTY chart exists', () => {
    const out = BD.resolveBrokerDefaults('XAUUSD', {
        account: { boundBrokerKey: 'mt5', boundServer: 'Deriv-Demo', currency: 'USD', leverage: 100 },
        fyersSpec: { symbol: 'NSE:NIFTY50-INDEX', source: 'fyers_spec', exchange: 'NSE', min_lot: 1 },
    });
    assert.equal(out.broker, 'mt5');
    assert.equal(out.currency, 'USD');
    assert.equal(out.curSym, '$');
    assert.equal(out.contractSize, 100);
    assert.ok(!out.summaryText.includes('FYERS'));
    assert.ok(!out.summaryText.includes('INR'));
});

test('snapshot_store generates fresh _rN account IDs preserving older runs and resolves bound metadata', () => {
    const combo = { symbol: 'XAUUSD', res: '5', broker: 'DERIV-DEMO' };
    const base = Store.makeCanonicalAccountId('Trendline Touch Retest', combo);
    const r2 = Store.makeFreshAccountId('Trendline Touch Retest', combo, [base]);
    const r3 = Store.makeFreshAccountId('Trendline Touch Retest', combo, [base, r2]);
    assert.equal(r2, `${base}_r2`);
    assert.equal(r3, `${base}_r3`);
    assert.equal(Store.isUnifiedStrategyId(r2), true);
    assert.equal(Store.isPersistentSandboxId(r3), true);

    const prevPt = globalThis.PaperTrading;
    globalThis.PaperTrading = {
        getAccountById: (id) => id === base ? { id: base, strategyName: 'Trendline Touch Retest', boundServer: 'Deriv-Demo', currency: 'USD' } : null,
    };
    try {
        const bm = Store.resolveBoundMetaSync(base);
        assert.equal(bm.brokerKey, 'mt5');
        assert.equal(bm.server, 'Deriv-Demo');
        assert.equal(bm.currency, 'USD');
        assert.equal(Store.getBoundCurrencyForStrategy('Trendline Touch Retest', null, base), 'USD');
    } finally {
        globalThis.PaperTrading = prevPt;
    }
});

test('launcher prompts Open Existing / Rerun Same / Start Fresh (Keep Old) on duplicate strategy launch', () => {
    const lSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/launcher.js'), 'utf8');
    assert.ok(lSrc.includes("id: 'continue'"), 'must offer Open Existing');
    assert.ok(lSrc.includes("id: 'rerun'"), 'must offer Rerun Same');
    assert.ok(lSrc.includes("id: 'fresh'"), 'must offer Start Fresh (Keep Old)');
    assert.ok(lSrc.includes('makeFreshAccountId'), 'fresh choice must allocate _rN account ID');
    assert.ok(lSrc.includes('tv-sl-dup-hint'), 'modal must warn inline when saved runs exist');
});

test('TVBrokerAccountMenuDetails builds per-ledger breakdown and keeps USD & INR totals separate', () => {
    const pt = {
        getAccountSummary: (id, sc) => {
            if (sc === 'main') return { equity: 100250, balance: 100000, floatingPnl: 250, openPositionsCount: 1, pendingOrdersCount: 0 };
            if (sc === 'replay') return { equity: 99800, balance: 100000, floatingPnl: -200, openPositionsCount: 0, pendingOrdersCount: 1 };
            return { equity: 100000, balance: 100000, floatingPnl: 0, openPositionsCount: 0, pendingOrdersCount: 0 };
        },
    };
    const bd2 = BAMD.buildPaperBreakdown({ id: 'paper_default', currency: 'USD', replayPermission: 'both_isolated' }, pt, null, null);
    assert.equal(bd2.kind, 'normal');
    assert.equal(bd2.ledgers.length, 2);
    assert.equal(bd2.ledgers[0].label, 'Live');
    assert.equal(bd2.ledgers[1].label, 'Replay');
    const bd = BAMD.buildPaperBreakdown({ id: 'paper_default', currency: 'USD', replayPermission: 'all_isolated' }, pt, null, null);
    assert.equal(bd.kind, 'normal');
    assert.equal(bd.ledgers.length, 3);
    assert.equal(bd.ledgers[0].label, 'Live');
    assert.equal(bd.ledgers[0].pos, 1);
    assert.equal(bd.ledgers[1].label, 'Replay');
    assert.equal(bd.ledgers[1].ord, 1);
    assert.equal(bd.ledgers[2].label, 'BT');

    const html = BAMD.renderBreakdownHtml({ id: 'paper_default', name: 'Paper Sim', isSelected: true, breakdown: bd }, 'main');
    assert.ok(html.includes('data-qa-scope="main"') && html.includes('data-qa-scope="replay"') && html.includes('data-qa-scope="backtest"'));

    const tot = BAMD.formatPortfolioTotals([
        { currency: 'USD', eq: 100000, posCnt: 1, ordCnt: 0 },
        { currency: 'USD', eq: 95488.66, posCnt: 2, ordCnt: 0 },
        { currency: 'INR', eq: 50000, posCnt: 0, ordCnt: 1 },
    ]);
    assert.equal(tot.eqText, '$195.5k · ₹50k');
    assert.equal(tot.pos, 3);
    assert.equal(tot.ord, 1);
});
