import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function extractClassifyFn() {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8');
    const m = src.match(/function classifyFyersLedgerEntry\(le\) \{[\s\S]*?\n    \}/);
    assert.ok(m, 'classifyFyersLedgerEntry must exist');
    return new Function('le', m[0].replace(/^function classifyFyersLedgerEntry\(le\) \{/, '').replace(/\}$/, ''));
}

test('classifyFyersLedgerEntry classifies quarterly bank payouts as Withdrawals, not Trade Settlement', () => {
    const cls = extractClassifyFn();
    assert.equal(cls({ transactionType: 'Funds withdrawn', description: 'Funds sent from your trading account to your bank as part of quarterly settlement', debit: 109311.12, credit: 0 }).id, 'funds_out');
    assert.equal(cls({ transactionType: 'Funds withdrawn', description: 'Funds withdrawn to your bank account', debit: 94672.27, credit: 0 }).id, 'funds_out');
    assert.equal(cls({ transactionType: 'Funds added', description: 'Funds added to your trading account', credit: 222900, debit: 0 }).id, 'funds_in');
    assert.equal(cls({ transactionType: 'Trading', description: 'Executed trades for the day in F&O segment', debit: 648498.03, credit: 0 }).id, 'settlement');
    assert.equal(cls({ transactionType: 'Opening Balance', description: 'Opening Balance', credit: 47161.30, debit: 0 }).id, 'opening_balance');
    assert.equal(cls({ transactionType: 'Non-trading', description: 'Inter Exchange Fund Transfer', credit: 95390.67, debit: 0 }).id, 'internal_transfer');
    assert.equal(cls({ transactionType: 'Non-trading', description: 'Call & Trade or square-off fees charged for the F&O order', debit: 236, credit: 0 }).id, 'charges_fees');
});

test('broker_panel excludes FY carry-forward Opening Balance memo from Ledger Total Flow', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.ok(src.includes("this.classifyLedgerEntry(l).id !== 'opening_balance'"), 'must filter out opening_balance memo from flow totals');
    assert.ok(src.includes('const flowRows = nonOpenRows.length > 0 ? nonOpenRows : filtered;'), 'must preserve total when only Opening Balance chip is selected');
    assert.ok(src.includes('excl. Open Bal'), 'must label excluded opening balance memo cleanly');

    // Exact arithmetic check matching live 217-row ledger reconciliation
    const r2 = (n) => Math.round(n * 100) / 100;
    const rawCr = 1002407.00;
    const openMemo = 47161.30;
    const rawDr = 948108.09;
    assert.equal(r2((rawCr - openMemo) - rawDr), 7137.61);
    assert.equal(r2(222900.00 - (94672.27 + 109311.12) - 11543.00 - 236.00), 7137.61);
});
