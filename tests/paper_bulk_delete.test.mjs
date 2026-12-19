import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pbd = require('../public/features/paper_bulk_delete.js');

const sampleAccounts = [
    { id: 'acc_def', name: 'Default Paper', mainScope: { posCount: 0, ordCount: 0 }, replayScope: { posCount: 0, ordCount: 0 } },
    { id: 'acc_open', name: 'Active Swing', mainScope: { posCount: 2, ordCount: 1 }, replayScope: { posCount: 0, ordCount: 0 } },
    { id: 'acc_replay', name: 'Replay Only', mainScope: { posCount: 0, ordCount: 0 }, replayScope: { posCount: 1, ordCount: 0 } },
    { id: 'acc_empty', name: 'Scratch Empty', mainScope: { posCount: 0, ordCount: 0 }, replayScope: { posCount: 0, ordCount: 0 } }
];

test('countAccountOpenRecords combines main and replay scopes and prefers hotCache', () => {
    const c1 = pbd.countAccountOpenRecords(sampleAccounts[1], {});
    assert.deepEqual(c1, { posCount: 2, ordCount: 1, totalActive: 3 });

    const c2 = pbd.countAccountOpenRecords(sampleAccounts[2], {});
    assert.deepEqual(c2, { posCount: 1, ordCount: 0, totalActive: 1 });

    const c3 = pbd.countAccountOpenRecords(sampleAccounts[0], {
        'acc_def::main': { positions: [{ ticket: 1 }], orders: [] },
        'acc_def::replay': { positions: [], orders: [{ ticket: 2 }] }
    });
    assert.deepEqual(c3, { posCount: 1, ordCount: 1, totalActive: 2 });
});

test('selectEmptyIds returns only accounts with zero open positions and zero pending orders', () => {
    const ids = pbd.selectEmptyIds(sampleAccounts, {});
    assert.deepEqual(ids, ['acc_def', 'acc_empty']);
});

test('planBulkArchive keeps 1 required account (preferring defaultAccountId) when all selected', () => {
    const plan = pbd.planBulkArchive(
        sampleAccounts,
        ['acc_def', 'acc_open', 'acc_replay', 'acc_empty'],
        { defaultAccountId: 'acc_def', activeAccountId: 'acc_open', hotCache: {} }
    );
    assert.equal(plan.keptRequired?.id, 'acc_def');
    assert.deepEqual(plan.toArchive.map((a) => a.id), ['acc_open', 'acc_replay', 'acc_empty']);
    assert.deepEqual(plan.withOpenIds, ['acc_open', 'acc_replay']);
    assert.deepEqual(plan.emptyIds, ['acc_empty']);
});

test('planBulkArchive does not keep extra account when at least one remains unselected', () => {
    const plan = pbd.planBulkArchive(
        sampleAccounts,
        ['acc_empty', 'acc_replay', 'ghost_id'],
        { defaultAccountId: 'acc_def', activeAccountId: 'acc_def', hotCache: {} }
    );
    assert.equal(plan.keptRequired, null);
    assert.deepEqual(plan.toArchive.map((a) => a.id), ['acc_replay', 'acc_empty']);
    assert.deepEqual(plan.withOpenIds, ['acc_replay']);
    assert.deepEqual(plan.emptyIds, ['acc_empty']);
});

test('planBulkArchive falls back to activeAccountId when default is absent', () => {
    const plan = pbd.planBulkArchive(
        sampleAccounts.slice(1),
        ['acc_open', 'acc_replay', 'acc_empty'],
        { defaultAccountId: 'missing', activeAccountId: 'acc_open', hotCache: {} }
    );
    assert.equal(plan.keptRequired?.id, 'acc_open');
    assert.deepEqual(plan.toArchive.map((a) => a.id), ['acc_replay', 'acc_empty']);
});

test('formatArchiveSummaryText renders exact record breakdown', () => {
    const txt = pbd.formatArchiveSummaryText({ openPos: 3, pendingOrd: 2, closedTrades: 14, ledgerRows: 42 });
    assert.equal(txt, '3 open pos · 2 pending ord · 14 closed trades · 42 ledger rows');
});
