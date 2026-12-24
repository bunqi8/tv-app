import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../public/features/indicator_strategy/snapshot_store.js');
const sync = require('../public/features/indicator_strategy/snapshot_sync.js');
const mgr = require('../public/features/indicator_strategy/snapshot_manager.js');
const tempPaper = require('../public/features/indicator_strategy/temp_paper.js');
const brokerDefaults = require('../public/features/indicator_strategy/broker_defaults.js');

test('separate persistent HL and TV account IDs per strategy + combo', () => {
    const combo = { symbol: 'MT5:XAUUSD', res: '5', broker: 'FIVEPERCENTONLINE-REAL' };
    const hlId = store.makeAccountId('Trendline Touch Retest', 'headless', combo);
    const tvId = store.makeAccountId('Trendline Touch Retest', 'tv_chart', combo);
    assert.ok(hlId.startsWith('paper_temp_hl_'));
    assert.ok(tvId.startsWith('paper_temp_tv_'));
    assert.notEqual(hlId, tvId);
    assert.equal(store.parseSourceFromAccountId(hlId), 'headless');
    assert.equal(store.parseSourceFromAccountId(tvId), 'tv_chart');
    assert.equal(store.parseSourceFromAccountId('paper_temp_plain'), '');
    assert.equal(store.isPersistentSandboxId(hlId), true);
    assert.equal(store.isPersistentSandboxId(tvId), true);
    assert.equal(store.isPersistentSandboxId('paper_temp_plain'), false);
    assert.equal(store.isPersistentSandboxId('paper_default'), false);
});

test('fingerprint detects code, inputs, TP policy, fees, broker spec, and bar source drift', () => {
    const baseCtx = {
        code: 'function main(){ return 1; }',
        defs: [{ id: 'len', defval: 14 }],
        inputs: { len: 14 },
        tpPolicy: { tpMode: 'auto', slMode: 'auto', coverFeesInTp: false },
        chainPolicy: { allowConcurrentChains: false, maxConcurrentChains: 5 },
        sizing: { fixedLots: 0.01, commissionPerLot: 5, spreadPips: 59, slippagePips: 10, swapPerLotPerDay: 100, swapTzOffsetSec: 0 },
        spec: { source: 'mt5_spec', contractSize: 100, pipUnit: 0.01, digits: 2 },
        barSource: { broker: 'MT5@5ERS', sourceRes: '1', anchorStartMs: 1700000000000 },
    };
    const fp0 = sync.buildFingerprint(baseCtx);
    assert.equal(sync.diffFingerprints(fp0, sync.buildFingerprint(baseCtx)).changed, false);

    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, code: 'function main(){ return 2; }' })).reasons, ['code']);
    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, inputs: { len: 20 } })).reasons, ['inputs']);
    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, tpPolicy: { tpMode: 'manual', tpRr: 2 } })).reasons, ['tp_policy']);
    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, sizing: { ...baseCtx.sizing, spreadPips: 70 } })).reasons, ['fees']);
    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, spec: { ...baseCtx.spec, source: 'inferred' } })).reasons, ['broker_spec']);
    assert.deepEqual(sync.diffFingerprints(fp0, sync.buildFingerprint({ ...baseCtx, barSource: { ...baseCtx.barSource, anchorStartMs: 1700000060000 } })).reasons, ['bar_source']);
});

test('computeDeltaWindow calculates minimal warmup and progressive widen stages', () => {
    const lastBarMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
    const w0 = sync.computeDeltaWindow({ lastBarMs, res: '5', recommendedBars: 250, nowMs, widenStage: 0 });
    const w1 = sync.computeDeltaWindow({ lastBarMs, res: '5', recommendedBars: 250, nowMs, widenStage: 1 });
    const w2 = sync.computeDeltaWindow({ lastBarMs, res: '5', recommendedBars: 250, nowMs, widenStage: 2 });
    assert.equal(w0.toMs, nowMs);
    assert.ok(w0.fromMs < lastBarMs);
    assert.equal(w0.widenDays, 0);
    assert.equal(w1.widenDays, 30);
    assert.equal(w2.widenDays, 90);
    assert.ok(w1.fromMs < w0.fromMs);
    assert.ok(w2.fromMs < w1.fromMs);
});

test('verifyOverlapAndMerge appends post-cutoff + spanning open-chain exits on exact overlap match', () => {
    const t0 = 1700000000000;
    const saved = [
        { time: t0 + 1000, action: 'BUY', chainId: 'TLB_old1', price: 3500.0, tag: 'entry' },
        { time: t0 + 5000, action: 'CLOSE', chainId: 'TLB_old1', price: 3510.0, tag: 'TP' },
        { time: t0 + 9000, action: 'SELL', chainId: 'TLB_span1', price: 3520.0, tag: 'entry' },
    ];
    const delta = [
        { time: t0 + 5000, action: 'CLOSE', chainId: 'TLB_old1', price: 3510.0, tag: 'TP' },
        { time: t0 + 9000, action: 'SELL', chainId: 'TLB_span1', price: 3520.0, tag: 'entry' },
        { time: t0 + 15000, action: 'UPDATE_TP', chainId: 'TLB_span1', price: 3515.0, tp: 3520.0, tag: 'BE' },
        { time: t0 + 20000, action: 'CLOSE', chainId: 'TLB_span1', price: 3505.0, tag: 'TP' },
    ];
    const res = sync.verifyOverlapAndMerge({
        savedSignals: saved,
        deltaSignals: delta,
        overlapStartMs: t0 + 4000,
        cutoffMs: t0 + 10000,
    });
    assert.equal(res.ok, true);
    assert.equal(res.matchedOverlap, 2);
    assert.equal(res.addedCount, 2);
    assert.equal(res.spanningCount, 2);
    assert.equal(res.merged.length, 5);
    assert.equal(res.merged[4].chainId, 'TLB_span1');
    assert.equal(res.merged[4].action, 'CLOSE');
});

test('verifyOverlapAndMerge rejects price, missing, and extra signal mismatches inside overlap', () => {
    const t0 = 1700000000000;
    const saved = [
        { time: t0 + 5000, action: 'BUY', chainId: 'TLB_a', price: 3500.0, tag: 'entry' },
        { time: t0 + 8000, action: 'CLOSE', chainId: 'TLB_a', price: 3512.0, tag: 'TP' },
    ];
    const priceDiff = sync.verifyOverlapAndMerge({
        savedSignals: saved,
        deltaSignals: [
            { time: t0 + 5000, action: 'BUY', chainId: 'TLB_a', price: 3500.5, tag: 'entry' },
            { time: t0 + 8000, action: 'CLOSE', chainId: 'TLB_a', price: 3512.0, tag: 'TP' },
        ],
        overlapStartMs: t0 + 4000,
        cutoffMs: t0 + 10000,
    });
    assert.equal(priceDiff.ok, false);
    assert.equal(priceDiff.reason, 'overlap_mismatch');

    const extra = sync.verifyOverlapAndMerge({
        savedSignals: saved,
        deltaSignals: [
            ...saved,
            { time: t0 + 6000, action: 'SELL', chainId: 'TLB_ghost', price: 3505.0, tag: 'entry' },
        ],
        overlapStartMs: t0 + 4000,
        cutoffMs: t0 + 10000,
    });
    assert.equal(extra.ok, false);
    assert.equal(extra.mismatchCount, 1);

    const missing = sync.verifyOverlapAndMerge({
        savedSignals: saved,
        deltaSignals: [saved[0]],
        overlapStartMs: t0 + 4000,
        cutoffMs: t0 + 10000,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.mismatchCount, 1);
});

test('normalizeBarsMs converts seconds/ms and deduplicates ascending', () => {
    const out = sync.normalizeBarsMs([
        { time: 1700000300, o: 2, h: 4, l: 1, c: 3, v: 5 },
        { time: 1700000000000, open: 1, high: 3, low: 0.5, close: 2, volume: 7 },
        { time: 1700000300000, open: 2, high: 5, low: 1, close: 4, volume: 9 },
    ]);
    assert.equal(out.length, 2);
    assert.equal(out[0].time, 1700000000000);
    assert.equal(out[1].time, 1700000300000);
    assert.equal(out[1].high, 5);
    assert.equal(out[1].volume, 9);
});

test('renderStatusChipHtml renders HL/TV state badges and size', () => {
    const html = sync.renderStatusChipHtml({ signalSource: 'headless', syncState: 'modified', signalCount: 1200, sizeBytes: 204800 });
    assert.ok(html.includes('Modified'));
    assert.ok(html.includes('data-snap-chip="HL"'));
    assert.ok(html.includes('200 KB'));
    const tvHtml = sync.renderStatusChipHtml({ signalSource: 'tv_chart', syncState: 'cap_reached', signalCount: 50000, sizeBytes: 1500000 });
    assert.ok(tvHtml.includes('Cap reached'));
    assert.ok(tvHtml.includes('data-snap-chip="TV"'));
});

test('removeAllTempAccounts preserves persistent HL/TV accounts unless includePersistent is true', () => {
    const prevPt = globalThis.PaperTrading;
    const prevSt = globalThis.TVStrategySnapshotStore;
    try {
        globalThis.TVStrategySnapshotStore = store;
        globalThis.PaperTrading = {
            _meta: { accounts: [] },
            _hotCache: {},
            _historyMemCache: new Map(),
            _tempLedgerMap: new Map(),
            _statsCache: new Map(),
            notifyListeners() {},
        };
        const hl = tempPaper.ensureTempAccount('My Strat', { signalSource: 'headless', symbol: 'XAUUSD', res: '5' });
        const tv = tempPaper.ensureTempAccount('My Strat', { signalSource: 'tv_chart', symbol: 'XAUUSD', res: '5' });
        const tmp = tempPaper.ensureTempAccount('My Strat', { symbol: 'XAUUSD', res: '5' });
        assert.ok(hl.id.startsWith('paper_temp_hl_'));
        assert.ok(tv.id.startsWith('paper_temp_tv_'));
        assert.ok(tmp.id.startsWith('paper_temp_my_strat'));
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 3);

        const removedDefault = tempPaper.removeAllTempAccounts('My Strat');
        assert.equal(removedDefault, 1);
        assert.deepEqual(globalThis.PaperTrading._meta.accounts.map((a) => a.id).sort(), [hl.id, tv.id].sort());

        const removedAll = tempPaper.removeAllTempAccounts('My Strat', null, { includePersistent: true });
        assert.equal(removedAll, 2);
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 0);
    } finally {
        globalThis.PaperTrading = prevPt;
        globalThis.TVStrategySnapshotStore = prevSt;
    }
});

test('buildCurrentSpecAndSizing pins spreadPips without leaking live bid/ask quote spread', () => {
    const prevBd = globalThis.TVBrokerDefaults;
    const prevQ = globalThis._liveQuotesBySymbol;
    try {
        globalThis._liveQuotesBySymbol = { XAUUSD: { bid: 3500.0, ask: 3500.85 } };
        globalThis.TVBrokerDefaults = brokerDefaults;
        const out = mgr.buildCurrentSpecAndSizing('XAUUSD', { _sizingCustom: false });
        assert.ok(out.bd.liveSpreadPips > 0, 'live quote has non-zero spread');
        assert.equal(out.sizing.spreadPips, 0, 'historical run must NOT inherit live ask-bid spread automatically');
        const customOut = mgr.buildCurrentSpecAndSizing('XAUUSD', { _sizingCustom: true, spreadPips: 59 });
        assert.equal(customOut.sizing.spreadPips, 59);
    } finally {
        globalThis.TVBrokerDefaults = prevBd;
        globalThis._liveQuotesBySymbol = prevQ;
    }
});
