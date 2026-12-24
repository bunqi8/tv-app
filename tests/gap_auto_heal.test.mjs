import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GAH = require('../public/features/tv_bar_cache/gap_auto_heal.js');

test('isBaseCacheTF strictly accepts 1m, 1D, 5S/1S/1T and rejects derived TFs', () => {
    for (const ok of ['1', '1m', 'D', '1D', '5S', '1S', '1T']) assert.equal(GAH.isBaseCacheTF(ok), true, ok);
    for (const bad of ['2', '3', '5', '15', '30', '60', '240', 'W', '1W', 'M', '1M']) assert.equal(GAH.isBaseCacheTF(bad), false, bad);
});

test('planGapChunks merges overlaps, sorts newest-first, chunks at 7d for 1m, and enforces maxGapSec', () => {
    const t0 = Date.parse('2026-12-01T00:00:00Z') / 1000;
    const chunks = GAH.planGapChunks([
        { from: t0, to: t0 + 20 * 86400 },
        { from: t0 + 25 * 86400, to: t0 + 26 * 86400 },
        { from: t0 + 25.5 * 86400, to: t0 + 27 * 86400 },
    ], '1', { ignoreBackoff: true });
    assert.equal(chunks.length, 4); // 2d newest gap + 3 chunks (7d+7d+6d) for 20d gap
    assert.equal(chunks[0].gapFrom, t0 + 25 * 86400);
    assert.equal(chunks[0].gapTo, t0 + 27 * 86400);
    const autoOnly = GAH.planGapChunks([{ from: t0, to: t0 + 20 * 86400 }, { from: t0 + 25 * 86400, to: t0 + 26 * 86400 }], '1', { maxGapSec: GAH.AUTO_MAX_GAP_SEC, ignoreBackoff: true });
    assert.equal(autoOnly.length, 1);
    assert.equal(autoOnly[0].gapFrom, t0 + 25 * 86400);
});

test('formatGapWindow formats exact UTC/IST timestamps and duration for real 8h 30m gap', () => {
    const f = Date.parse('2026-12-23T13:18:55Z') / 1000;
    const t = Date.parse('2026-12-23T21:49:00Z') / 1000;
    const w = GAH.formatGapWindow({ from: f, to: t });
    assert.equal(w.durLabel, '8h 30m');
    assert.ok(w.fromLabel.includes('2026-12-23 13:18Z') && w.fromLabel.includes('18:48 IST'));
    assert.ok(w.toLabel.includes('2026-12-23 21:49Z') && w.toLabel.includes('03:19 IST'));
});

test('healGapRange enforces strict MT5@server match and never falls back to FYERS', async () => {
    GAH.resetAttemptsForTest();
    const prevMt5 = globalThis.MT5API;
    const prevFyers = globalThis.FyersAPI;
    const prevBc = globalThis.TVBarCache;
    let calledAcc = '';
    let fyersCalled = false;
    globalThis.MT5API = {
        accounts: [{ id: 'acc-5ers', server: 'FivePercentOnline-Real', connected: true }, { id: 'acc-deriv', server: 'Deriv-Demo', connected: true }],
        fetchBars: async (_s, _r, _f, _t, _c, accId) => { calledAcc = accId; return [{ time: 1 }]; },
    };
    globalThis.FyersAPI = { getDeepHistory: async () => { fyersCalled = true; return { data: [] }; } };
    globalThis.TVBarCache = {
        getMeta: async () => ({ ranges: [] }),
        getSeriesReport: () => ({ internalGaps: [] }),
    };
    try {
        const f0 = Date.parse('2026-12-23T13:18:55Z') / 1000;
        const t0 = Date.parse('2026-12-23T21:49:00Z') / 1000;
        const bad = await GAH.healGapRange('MT5@FTMO-DEMO', 'XAUUSD', '1', f0, t0, { manual: true });
        assert.equal(bad.ok, false);
        assert.match(bad.error, /FTMO-DEMO/);
        assert.equal(fyersCalled, false);
        const good = await GAH.healGapRange('MT5@DERIV-DEMO', 'XAUUSD', '1', f0, t0, { manual: true });
        assert.equal(good.ok, true);
        assert.equal(calledAcc, 'acc-deriv');
        assert.equal(fyersCalled, false);
    } finally {
        globalThis.MT5API = prevMt5;
        globalThis.FyersAPI = prevFyers;
        globalThis.TVBarCache = prevBc;
    }
});

test('strict base-TF write gate and drawer gap/derived controls are wired', () => {
    const mw = fs.readFileSync('public/features/tv_bar_cache/mt5_wrap.js', 'utf8');
    const tbc = fs.readFileSync('public/features/tv_bar_cache.js', 'utf8');
    const rca = fs.readFileSync('public/features/indicator_strategy/range_cache_actions.js', 'utf8');
    const rcb = fs.readFileSync('public/features/indicator_strategy/range_cache_bar.js', 'utf8');
    assert.ok(mw.includes('if (!isBaseCacheTF(resolution)) return'));
    assert.ok(tbc.includes("_cRes === '1' || _cRes === 'D' || _cRes === '5S'"));
    assert.ok(rca.includes('tvrcb-clean-derived') && rca.includes('tvrcb-ah-toggle') && rca.includes('renderGapDetailRowHtml'));
    assert.ok(rcb.includes('data-rcb-gap-exp') && rcb.includes('scheduleAutoHeal') && rcb.includes('tv_bar_cache_updated'));
});

test('matchSymbolCaches preserves gaps on every row so expandable gap inspector renders UTC/IST details', () => {
    const M = require('../public/features/indicator_strategy/range_cache_math.js');
    const RCA = require('../public/features/indicator_strategy/range_cache_actions.js');
    const prevGah = globalThis.TVGapAutoHeal;
    globalThis.TVGapAutoHeal = GAH;
    try {
        const f = Date.parse('2026-12-23T13:18:55Z') / 1000;
        const t = Date.parse('2026-12-23T21:49:00Z') / 1000;
        const caches = [
            { key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::1', broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '1', barCount: 1000, earliestMs: f * 1000 - 86400000, latestMs: t * 1000 + 86400000, internalGaps: [{ from: f, to: t }], ttlInfo: { label: 'Forever' } },
            { key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::5', broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '5', barCount: 100, earliestMs: f * 1000 - 86400000, latestMs: t * 1000 + 86400000, internalGaps: [{ from: f, to: t }], ttlInfo: { label: '6d left' } },
        ];
        const { allRows } = M.matchSymbolCaches(caches, 'XAUUSD', '5');
        assert.equal(allRows.length, 2);
        for (const row of allRows) {
            assert.equal(row.gaps.length, 1, `missing gaps array on ${row.key}`);
            const html = RCA.renderGapDetailRowHtml(row, '');
            assert.ok(html.includes('is-gaprow') && html.includes('8h 30m') && html.includes('2026-12-23 13:18Z') && html.includes('18:48 IST'), `gap detail html missing for ${row.key}`);
        }
        assert.equal(allRows.find((r) => r.rawRes === '5').ttlLabel, '6d left');
    } finally {
        globalThis.TVGapAutoHeal = prevGah;
    }
});

test('gap inspector renders missing bar estimate, gap type, surrounding ranges, and save_failed reason', () => {
    const RCA = require('../public/features/indicator_strategy/range_cache_actions.js');
    const prevGah = globalThis.TVGapAutoHeal;
    globalThis.TVGapAutoHeal = GAH;
    try {
        const f = Date.parse('2026-12-23T13:18:55Z') / 1000;
        const t = Date.parse('2026-12-23T21:49:00Z') / 1000;
        const row = {
            key: 'MT5@FIVEPERCENTONLINE-REAL:XAUUSD::1',
            broker: 'MT5@FIVEPERCENTONLINE-REAL',
            symbol: 'XAUUSD',
            res: '1', rawRes: '1',
            gaps: [{ fromMs: f * 1000, toMs: t * 1000 }],
            ranges: [{ start: f - 86400, end: f }, { start: t, end: t + 3600 }],
            callHistory: [{ atMs: Date.now(), fromSec: f, toSec: t, status: 200, ok: false, outcome: 'save_failed', bars: 511, endpoint: 'mt5_ws_copy_rates_range', error: 'Out of Memory Error' }],
        };
        const html = RCA.renderGapDetailRowHtml(row, '');
        assert.ok(html.includes('~510 bars missing'));
        assert.ok(html.includes('Interior gap'));
        assert.ok(html.includes('Save Failed'));
        assert.ok(html.includes('Out of Memory Error'));
        assert.ok(html.includes('Before:') && html.includes('After:'));
        assert.ok(html.includes('511 bars') && html.includes('mt5_ws_copy_rates_range'));
    } finally {
        globalThis.TVGapAutoHeal = prevGah;
    }
});

test('getGapDiagnostic falls back to reload-persistent meta.failedSpans when RAM state is empty', () => {
    GAH.resetAttemptsForTest();
    const f = Date.parse('2026-12-23T13:18:55Z') / 1000;
    const t = Date.parse('2026-12-23T21:49:00Z') / 1000;
    const row = {
        failedSpans: [{ from: f, to: t, status: 200, error: 'Parquet merge OOM / refused', attempts: 2, atMs: 1798131200000 }],
    };
    const diag = GAH.getGapDiagnostic('MT5@FIVEPERCENTONLINE-REAL', 'XAUUSD', '1', { from: f, to: t }, row);
    assert.equal(diag.state, 'save_failed');
    assert.equal(diag.attempts, 2);
    assert.equal(diag.source, 'persisted');
    assert.match(diag.lastError, /OOM/);
});
