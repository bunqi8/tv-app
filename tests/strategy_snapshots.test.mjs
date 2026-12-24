import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const store = require('../public/features/indicator_strategy/snapshot_store.js');
const sync = require('../public/features/indicator_strategy/snapshot_sync.js');
const mgr = require('../public/features/indicator_strategy/snapshot_manager.js');
const tempPaper = require('../public/features/indicator_strategy/temp_paper.js');
const brokerDefaults = require('../public/features/indicator_strategy/broker_defaults.js');

test('unified canonical account ID normalizes broker/server aliases while separating distinct servers', () => {
    const combo1 = { symbol: 'MT5:XAUUSD', res: '5', broker: 'MT5@FIVEPERCENTONLINE-REAL' };
    const combo2 = { symbol: 'XAUUSD', res: '5m', broker: '5%ers' };
    const comboDeriv = { symbol: 'XAUUSD', res: '5', broker: 'MT5@DERIV-DEMO' };
    const id1 = store.makeCanonicalAccountId('Trendline Touch Retest', combo1);
    const id2 = store.makeCanonicalAccountId('Trendline Touch Retest', combo2);
    const idDeriv = store.makeCanonicalAccountId('Trendline Touch Retest', comboDeriv);
    assert.ok(id1.startsWith('paper_temp_strat_'));
    assert.ok(id1.includes('_5ers_xauusd_5'));
    assert.ok(idDeriv.includes('_deriv_xauusd_5'));
    assert.equal(id1, id2, 'server alias variance must NEVER create duplicate strategy accounts');
    assert.notEqual(id1, idDeriv, 'distinct broker servers (5%ers vs Deriv) must remain separate');
    assert.equal(store.shortBrokerDisplay('MT5@FIVEPERCENTONLINE-REAL'), '5%ers');
    assert.equal(store.shortBrokerDisplay('MT5@DERIV-DEMO'), 'Deriv');
    assert.equal(store.makeAccountId('Trendline Touch Retest', 'headless', combo1), id1);
    assert.equal(store.makeAccountId('Trendline Touch Retest', 'tv_chart', combo2), id1);
    const hlKey = store.makeLedgerKey(id1, 'headless');
    const tvKey = store.makeLedgerKey(id1, 'tv_chart');
    assert.equal(hlKey, `${id1}::bt::hl`);
    assert.equal(tvKey, `${id1}::bt::tv`);
    assert.equal(store.makeLedgerKey(id1, 'headless', 'live'), `${id1}::live::hl`);
    assert.equal(store.makeLedgerKey(id1, 'tv_chart', 'replay'), `${id1}::replay::tv`);
    assert.equal(store.parseSourceFromAccountId(hlKey), 'headless');
    assert.equal(store.parseSourceFromAccountId(tvKey), 'tv_chart');
    assert.equal(store.isUnifiedStrategyId(id1), true);
    assert.equal(store.isPersistentSandboxId(id1), true);
    assert.equal(store.isLegacySplitId('paper_temp_hl_foo_xauusd_5'), true);
    assert.equal(store.isPersistentSandboxId('paper_temp_plain'), false);
    assert.equal(store.isPersistentSandboxId('paper_default'), false);
    const c = store.compactSignal({ time: 1700000000000, action: 'BUY', chainId: 'C1', price: 3500, open: 3499, high: 3502, low: 3498, close: 3500, tag: 'entry' });
    assert.equal(c.open, undefined, 'redundant OHLC must be stripped in compact snapshot rows');
    assert.equal(c.price, 3500);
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

test('renderLedgerCardsHtml displays broker server label and sourceRes on HL card', () => {
    const html = sync.renderLedgerCardsHtml({
        hlMeta: { broker: 'MT5@FIVEPERCENTONLINE-REAL', barSource: { sourceRes: '5m from 1m' }, signalSource: 'headless', syncState: 'synced', signalCount: 1500, sizeBytes: 120000, summary: { endingEquity: 94488.33, openPosCount: 2 } },
        tvMeta: { signalSource: 'tv_chart', syncState: 'synced', signalCount: 80, sizeBytes: 8000, summary: { endingEquity: 100250, openPosCount: 0 } },
        activeSource: 'headless',
        curSym: '$',
    });
    assert.ok(html.includes('Headless (HL)'));
    assert.ok(html.includes('TV Chart (TV)'));
    assert.ok(html.includes('$94,488.33'));
    assert.ok(html.includes('$100,250'));
    assert.ok(html.includes('2 open'));
    assert.ok(html.includes('5m from 1m'));
    assert.ok(html.includes('data-lcard-act="catch-up"'));
    assert.ok(html.includes('data-lcard-act="grab-tv"'));
});

test('fetchDeltaBars reads 1m base cache and aggregates when snapshot sourceRes is 5m from 1m', async () => {
    const prevBc = globalThis.TVBarCache;
    const prevSl = globalThis.TVStrategyStreamLoader;
    let seenRes = '';
    try {
        const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
        globalThis.TVBarCache = {
            async readBars(_brk, _sym, r) {
                seenRes = r;
                return { bars: [0, 1, 2, 3, 4].map((i) => ({ time: t0 + i * 60000, open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 1 })) };
            },
        };
        globalThis.TVStrategyStreamLoader = {
            aggregateBars: (bars, arg) => [{ time: bars[0].time, open: bars[0].open, high: 16, low: 9, close: bars[bars.length - 1].close, volume: bars.length + arg * 0 }],
        };
        const out = await sync.fetchDeltaBars({ symbol: 'XAUUSD', res: '5', sourceRes: '5m from 1m', broker: 'MT5@FIVEPERCENTONLINE-REAL', fromSec: Math.floor(t0 / 1000), toSec: Math.floor(t0 / 1000) + 300 });
        assert.equal(seenRes, '1', 'must read 1m base cache instead of raw 5m bars');
        assert.equal(out.ok, true);
        assert.equal(out.source, 'cache(1→5)');
        assert.equal(out.bars.length, 1);
    } finally {
        globalThis.TVBarCache = prevBc;
        globalThis.TVStrategyStreamLoader = prevSl;
    }
});

test('removeAllTempAccounts preserves unified persistent strategy accounts unless includePersistent is true', () => {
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
        const unified = tempPaper.ensureTempAccount('My Strat', { accountId: store.makeCanonicalAccountId('My Strat', { symbol: 'XAUUSD', res: '5' }), symbol: 'XAUUSD', res: '5' });
        const tmp = tempPaper.ensureTempAccount('My Strat', { symbol: 'XAUUSD', res: '5' });
        assert.ok(unified.id.startsWith('paper_temp_strat_'));
        assert.equal(unified.persistentSandbox, true);
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 1, 'ensureTempAccount returns unified canonical account instead of creating a duplicate temp row');
        const legacyTmp = tempPaper.ensureTempAccount('Other', { accountId: 'paper_temp_legacy_other' });
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 2);

        const removedDefault = tempPaper.removeAllTempAccounts('Other');
        assert.equal(removedDefault, 1);
        assert.deepEqual(globalThis.PaperTrading._meta.accounts.map((a) => a.id), [unified.id]);

        const removedAll = tempPaper.removeAllTempAccounts('My Strat', null, { includePersistent: true });
        assert.equal(removedAll, 1);
        assert.equal(globalThis.PaperTrading._meta.accounts.length, 0);
        void tmp; void legacyTmp;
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

test('snapshot_ui builds parity pill, modified reason strip, dual-ledger delta, and Cache Manager HTML', () => {
    const ui = require('../public/features/indicator_strategy/snapshot_ui.js');
    const prevSt = globalThis.TVStrategySnapshotStore;
    try {
        globalThis.TVStrategySnapshotStore = store;
        assert.equal(ui.buildParityPill(null).label, 'Compare HL vs TV');
        assert.equal(ui.buildParityPill({ status: 'match', matched: 50, matchPct: 100 }).label, 'HL=TV 100%');
        assert.equal(ui.buildParityPill({ status: 'drift', chartOnly: 2, headlessOnly: 1, priceDiffs: 0, matched: 20, matchPct: 87 }).label, 'HL vs TV · 3 diff');

        const modHtml = ui.renderModifiedStripHtml({ syncState: 'modified', syncNote: 'Modified (inputs, fees, broker_spec) — frozen' });
        assert.ok(modHtml.includes('Parameters'));
        assert.ok(modHtml.includes('Fees / Pinned spread'));
        assert.ok(modHtml.includes('Broker spec'));
        assert.ok(modHtml.includes('data-mod-act="freeze"'));
        assert.ok(modHtml.includes('data-mod-act="rerun"'));

        const dHtml = ui.renderLedgerDeltaHtml(
            { summary: { endingEquity: 100500 }, newBarsHint: 14 },
            { summary: { endingEquity: 100380 } },
            { status: 'match', matched: 10, matchPct: 100 },
            '$'
        );
        assert.ok(dHtml.includes('+$120.00'));
        assert.ok(dHtml.includes('HL=TV 100%'));
        assert.ok(dHtml.includes('+14 new bars'));

        const cmHtml = ui.renderSavedAccountsStorageHtml();
        assert.ok(cmHtml.includes('Saved Strategy Accounts (HL + TV)'));
        assert.ok(cmHtml.includes('Kept safe when flushing bar cache'));
    } finally {
        globalThis.TVStrategySnapshotStore = prevSt;
    }
});
